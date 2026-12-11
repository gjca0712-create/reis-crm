import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canManageQueue } from "./message-permissions";
import { needsReply } from "./closing";
import {
  DEFAULT_SUPPORT_FILTERS,
  ordersFor,
  sortQueue,
  supportFilterWhere,
  supportOrderBy,
  type SupportFilters,
} from "./filters";

// Fila de atendimento do WhatsApp Suporte (whatsapp/suporte/page.tsx). Cada
// usuário vê a própria fila: quem está esperando alguém assumir e as conversas
// que estão com ele — CEO e Gerente também. Eles podem trocar pra visão
// "Equipe" (supervisão), que mostra ainda as conversas com os colegas. As
// finalizadas ficam no filtro da tela (Situação: Finalizados, lib/whatsapp/filters.ts).
// Setores (lib/whatsapp/sectors.ts): conversa transferida pra um setor só
// aparece em "Em espera" pra quem é dele (e pra CEO/Gerente). Sem setor
// (entrada geral, toda conversa nova) aparece pra todo mundo.
export type QueueSection = "waiting" | "mine" | "team" | "resolved";

// "mine" = a fila da pessoa (padrão, e a única pra quem não supervisiona);
// "team" = tudo, só pra CEO/Gerente.
export type QueueView = "mine" | "team";

// Cookie com a visão escolhida (Meus/Equipe) — cookie e não parâmetro na URL
// pra sobreviver aos redirects das actions (responder, assumir, resolver).
export const QUEUE_VIEW_COOKIE = "wa_suporte_visao";

// fallback: navegador que ainda não escolheu. CEO/Gerente abrem na Equipe — em
// "Meus" eles só veem a fila e o que está com eles, e com a fila vazia a tela
// ficava em branco ("o CEO não vê as conversas", 11/12/2026).
export function parseQueueView(value: string | undefined, fallback: QueueView = "mine"): QueueView {
  return value === "team" || value === "mine" ? value : fallback;
}

export function defaultQueueView(role: string): QueueView {
  return canManageQueue(role) ? "team" : "mine";
}

export const QUEUE_SECTION_LABELS: Record<QueueSection, string> = {
  waiting: "Em espera",
  mine: "Com você",
  team: "Com a equipe",
  resolved: "Finalizadas",
};

// Mensagem de seção vazia (só nas seções da fila — as outras somem vazias).
export const QUEUE_SECTION_EMPTY: Partial<Record<QueueSection, string>> = {
  waiting: "Ninguém esperando.",
  mine: "Nenhuma conversa com você.",
};

// sector: setor de quem está vendo (User.sector) — ver loadQueueViewer.
export type QueueViewer = { userId: string; role: string; sector?: string | null };
type Viewer = QueueViewer;
type QueuedConversation = { status: string; assignedToId: string | null; sector?: string | null };

// Setor da pessoa logada (não vai no token da sessão: o CEO pode trocar o
// setor de alguém a qualquer hora e tem que valer na hora).
export async function loadQueueViewer(session: { userId: string; role: string }): Promise<QueueViewer> {
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { sector: true } });
  return { userId: session.userId, role: session.role, sector: user?.sector ?? null };
}

// Conversa em espera de um setor: só o próprio setor (e CEO/Gerente) enxerga.
export function canSeeWaiting(viewer: Viewer, sector: string | null | undefined): boolean {
  return canManageQueue(viewer.role) || !sector || sector === viewer.sector;
}

function waitingWhere(viewer: Viewer): Prisma.ConversationWhereInput {
  if (canManageQueue(viewer.role)) return {};
  return viewer.sector ? { OR: [{ sector: null }, { sector: viewer.sector }] } : { sector: null };
}

// Por que essa pessoa não pode mexer na conversa (responder, assumir,
// resolver, transferir) — null = pode. A tela já esconde; as actions conferem
// de novo, porque a tela só atualiza a cada 12s.
export function queueBlockReason(
  viewer: Viewer,
  conversation: QueuedConversation
): "assumida-por-outro" | "outro-setor" | null {
  if (canManageQueue(viewer.role)) return null;
  if (conversation.assignedToId && conversation.assignedToId !== viewer.userId) return "assumida-por-outro";
  if (!conversation.assignedToId && conversation.status !== "RESOLVED" && !canSeeWaiting(viewer, conversation.sector)) {
    return "outro-setor";
  }
  return null;
}

// Visão "Equipe" só vale pra quem supervisiona; pros outros é sempre a própria fila.
export function seesWholeTeam(viewer: Viewer, view: QueueView): boolean {
  return view === "team" && canManageQueue(viewer.role);
}

// Ordem das seções na lista, de cima pra baixo.
export function visibleQueueSections(viewer: Viewer, view: QueueView = "mine"): QueueSection[] {
  return seesWholeTeam(viewer, view) ? ["waiting", "mine", "team"] : ["waiting", "mine"];
}

// Resolvida nunca fica atribuída (resolveConversation solta), então o que
// sobra em aberto ou está livre (em espera) ou com alguém.
export function queueSection(conversation: QueuedConversation, userId: string): QueueSection {
  if (conversation.status === "RESOLVED") return "resolved";
  if (!conversation.assignedToId) return "waiting";
  return conversation.assignedToId === userId ? "mine" : "team";
}

// Filtro no banco equivalente a visibleQueueSections: nunca as finalizadas, e
// na própria fila também não as dos colegas.
export function queueListWhere(viewer: Viewer, view: QueueView = "mine"): Prisma.ConversationWhereInput {
  if (seesWholeTeam(viewer, view)) return { status: { not: "RESOLVED" } };
  return {
    status: { not: "RESOLVED" },
    OR: [{ assignedToId: viewer.userId }, { AND: [{ assignedToId: null }, waitingWhere(viewer)] }],
  };
}

export function groupByQueueSection<T extends QueuedConversation>(
  conversations: T[],
  viewer: Viewer,
  view: QueueView = "mine"
): { section: QueueSection; conversations: T[] }[] {
  return visibleQueueSections(viewer, view).map((section) => ({
    section,
    conversations: conversations.filter(
      (c) => queueSection(c, viewer.userId) === section && (section !== "waiting" || canSeeWaiting(viewer, c.sector))
    ),
  }));
}

// A conversa que abre depois de concluir um atendimento: a primeira da fila na
// ordem da tela (com os filtros e a ordem escolhidos), sem contar as
// finalizadas. null = fila vazia. skipId: a que acabou de sair (transferida) —
// CEO/Gerente ainda a veem na espera.
export async function firstInQueue(
  viewer: Viewer,
  view: QueueView = "mine",
  skipId?: string,
  filters?: SupportFilters
): Promise<string | null> {
  // A situação do filtro não conta aqui: a próxima é sempre da fila em aberto.
  const queueFilters: SupportFilters = { ...(filters ?? DEFAULT_SUPPORT_FILTERS), status: "abertos" };
  const order = ordersFor("abertos").some((o) => o.id === queueFilters.order) ? queueFilters.order : "atividade";
  const open = await prisma.conversation.findMany({
    where: {
      AND: [queueListWhere(viewer, view), supportFilterWhere(queueFilters), ...(skipId ? [{ id: { not: skipId } }] : [])],
    },
    orderBy: supportOrderBy(order),
    select: {
      id: true,
      status: true,
      assignedToId: true,
      sector: true,
      lastMessageAt: true,
      messages: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { direction: true, body: true, mediaType: true },
      },
    },
  });
  const sorted: typeof open = order === "chegada" ? sortQueue(await withWaitingSince(open), order) : open;
  return groupByQueueSection(sorted, viewer, view).flatMap((s) => s.conversations)[0]?.id ?? null;
}

// Aba "Sem resposta +4h": clientes esperando resposta há mais de 4 horas,
// estejam em espera ou já com alguém — o mais antigo primeiro. A escolha da aba
// fica num cookie (igual ao Meus/Equipe), pra sobreviver ao Resolvido/próxima.
export const OVERDUE_MS = 4 * 60 * 60_000;
// "retornos": orçamentos com retorno pro cliente marcado (lib/whatsapp/outcome.ts).
export type QueueTab = "fila" | "atrasadas" | "retornos";
export const QUEUE_TAB_COOKIE = "wa_suporte_aba";

export function parseQueueTab(value: string | undefined): QueueTab {
  return value === "atrasadas" || value === "retornos" ? value : "fila";
}

// Desde quando cada conversa espera resposta: a primeira mensagem do cliente
// depois da nossa última (apagada pra todos não conta). Calculado no banco —
// a lista só carrega as 10 últimas mensagens, e quem mandou mais que isso
// seguido estaria esperando há mais tempo do que elas mostram.
// Uma passada só pelas mensagens (a última nossa de cada conversa vem da
// janela), em vez de uma subconsulta por mensagem do cliente.
export async function unansweredSince(conversationIds: string[]): Promise<Map<string, Date>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ id: string; since: Date }[]>`
    SELECT t.id, MIN(t."createdAt") AS since
    FROM (
      SELECT m."conversationId" AS id, m.direction, m."createdAt",
        MAX(CASE WHEN m.direction = 'OUT' THEN m."createdAt" END)
          OVER (PARTITION BY m."conversationId") AS "lastOut"
      FROM "Message" m
      WHERE m."conversationId" IN (${Prisma.join(conversationIds)})
        AND m."deletedAt" IS NULL
    ) t
    WHERE t.direction = 'IN' AND (t."lastOut" IS NULL OR t."createdAt" > t."lastOut")
    GROUP BY t.id
  `;
  return new Map(rows.map((r) => [r.id, r.since]));
}

// As últimas mensagens de cada conversa da lista (a mais nova primeiro): a
// prévia, quem falou por último e há quanto tempo espera. Em SQL porque o
// include do Prisma com take busca TODAS as mensagens das conversas e corta
// na memória — com 300 conversas abertas, cada atualização da tela (a cada
// mensagem nova, em toda tela aberta) relia o histórico inteiro da fila.
export type ListMessage = { direction: string; body: string; mediaType: string | null; createdAt: Date };
export const LIST_MESSAGES_PER_CONVERSATION = 10;

export async function recentMessages(
  conversationIds: string[],
  perConversation = LIST_MESSAGES_PER_CONVERSATION
): Promise<Map<string, ListMessage[]>> {
  const byConversation = new Map<string, ListMessage[]>();
  if (conversationIds.length === 0) return byConversation;
  const rows = await prisma.$queryRaw<(ListMessage & { conversationId: string })[]>`
    SELECT t."conversationId", t.direction, t.body, t."mediaType", t."createdAt"
    FROM (
      SELECT m."conversationId", m.direction, m.body, m."mediaType", m."createdAt",
        ROW_NUMBER() OVER (PARTITION BY m."conversationId" ORDER BY m."createdAt" DESC) AS rn
      FROM "Message" m
      WHERE m."conversationId" IN (${Prisma.join(conversationIds)})
        AND m."deletedAt" IS NULL
    ) t
    WHERE t.rn <= ${perConversation}
    ORDER BY t."createdAt" DESC
  `;
  for (const { conversationId, ...message } of rows) {
    const list = byConversation.get(conversationId);
    if (list) list.push(message);
    else byConversation.set(conversationId, [message]);
  }
  return byConversation;
}

type WithMessages = {
  id: string;
  status: string;
  messages: { direction: string; body: string | null; mediaType?: string | null }[];
};

// Põe waitingSince (desde quando espera resposta, ou null) em cada conversa.
export async function withWaitingSince<T extends WithMessages>(conversations: T[]): Promise<(T & { waitingSince: Date | null })[]> {
  const waiting = conversations.filter((c) => c.status !== "RESOLVED" && needsReply(c.messages[0]));
  const since = await unansweredSince(waiting.map((c) => c.id));
  return conversations.map((c) => ({ ...c, waitingSince: since.get(c.id) ?? null }));
}

export function overdueConversations<T extends { waitingSince: Date | null }>(conversations: T[], now: Date): T[] {
  return conversations
    .filter((c) => c.waitingSince && now.getTime() - c.waitingSince.getTime() >= OVERDUE_MS)
    .sort((a, b) => a.waitingSince!.getTime() - b.waitingSince!.getTime());
}
