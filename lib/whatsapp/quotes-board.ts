import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canManageQueue } from "./message-permissions";
import { queueBlockReason, type QueueViewer } from "./queue";
import { followUpLabel, quoteLostReasonLabel, quoteMade } from "./outcome";

// Tela Orçamentos (whatsapp/orcamentos): todos os orçamentos marcados nas
// conversas num lugar só. Atendente só vê os que ele mesmo marcou; CEO e
// Gerente, os da equipe. A aba Retornos do Suporte continua com os do dia, do
// lado do chat.

export type QuoteTab = "hoje" | "abertos" | "vendidos" | "perdidos";

export const QUOTE_TABS: { id: QuoteTab; label: string }[] = [
  { id: "hoje", label: "Retornar hoje" },
  { id: "abertos", label: "Todos em aberto" },
  { id: "vendidos", label: "Viraram venda" },
  { id: "perdidos", label: "Não fecharam" },
];

export type QuoteOrder = "data" | "valor";

// Só os fechados têm período: em aberto aparece sempre, de qualquer data.
export const QUOTE_PERIODS = [30, 90, 365] as const;

export const QUOTE_ROWS_MAX = 200;

export type QuoteRow = {
  id: string; // a conversa do orçamento
  number: number;
  customerId: string;
  customerName: string;
  value: number | null;
  quotedAt: Date;
  closedAt: Date | null;
  lostReason: string | null;
  followUp: { text: string; late: boolean } | null; // só em aberto
  calls: number;
  agentName: string | null;
  canOpen: boolean; // dá pra abrir a conversa no Suporte
};

export type QuoteTabSummary = { count: number; value: number; withoutValue: number };

export type QuotesBoard = {
  tab: QuoteTab;
  summary: Record<QuoteTab, QuoteTabSummary>;
  late: number;
  rows: QuoteRow[]; // os da aba escolhida, até QUOTE_ROWS_MAX
  total: number;
};

// Nome, telefone (4+ dígitos) ou número do atendimento ("#123").
function searchWhere(q: string): Prisma.ConversationWhereInput {
  if (!q) return {};
  const digits = q.replace(/\D/g, "");
  return {
    OR: [
      { customer: { name: { contains: q, mode: "insensitive" } } },
      ...(digits.length >= 4 ? [{ customer: { phone: { contains: digits } } }] : []),
      ...(/^#?\d{1,9}$/.test(q) ? [{ number: Number(digits) }] : []),
    ],
  };
}

// Orçamentos de uma pessoa, mesmo os que outro atendente transformou em venda
// (quotedById vazio: feito antes do campo existir — ver quoteMade).
function quoteMadeBy(userId: string): Prisma.ConversationWhereInput {
  return { OR: [{ quotedById: userId }, { quotedById: null, outcomeAgentId: userId }] };
}

export async function loadQuotesBoard(
  viewer: QueueViewer,
  filters: { tab: QuoteTab | null; q: string; agentId: string | null; order: QuoteOrder; days: number },
  now = new Date()
): Promise<QuotesBoard> {
  const manager = canManageQueue(viewer.role);
  const agentId = manager ? filters.agentId : viewer.userId;
  const quotes = await prisma.conversation.findMany({
    where: {
      AND: [
        agentId ? quoteMadeBy(agentId) : {},
        searchWhere(filters.q),
        {
          OR: [
            { quoteStatus: "ABERTO" },
            {
              quoteStatus: { in: ["VENDIDO", "PERDIDO"] },
              quoteClosedAt: { gte: new Date(now.getTime() - filters.days * 86_400_000) },
            },
          ],
        },
      ],
    },
    select: {
      id: true,
      number: true,
      status: true,
      sector: true,
      assignedToId: true,
      createdAt: true,
      outcomeAt: true,
      outcomeValue: true,
      quoteStatus: true,
      quoteLostReason: true,
      quoteClosedAt: true,
      followUpAt: true,
      followUpCount: true,
      outcomeAgentId: true,
      outcomeAgent: { select: { name: true } },
      quotedAt: true,
      quotedById: true,
      quotedBy: { select: { name: true } },
      customer: { select: { id: true, name: true } },
    },
  });

  const empty = (): QuoteTabSummary => ({ count: 0, value: 0, withoutValue: 0 });
  const summary: Record<QuoteTab, QuoteTabSummary> = {
    hoje: empty(),
    abertos: empty(),
    vendidos: empty(),
    perdidos: empty(),
  };
  const byTab: Record<QuoteTab, { row: QuoteRow; sortAt: number }[]> = { hoje: [], abertos: [], vendidos: [], perdidos: [] };
  let late = 0;

  for (const c of quotes) {
    const open = c.quoteStatus === "ABERTO";
    const followUpAt = c.followUpAt ?? now;
    const when = open ? followUpLabel(followUpAt, now) : null;
    if (when?.late) late++;
    const value = c.outcomeValue === null ? null : Number(c.outcomeValue);
    const row: QuoteRow = {
      id: c.id,
      number: c.number,
      customerId: c.customer.id,
      customerName: c.customer.name,
      value,
      quotedAt: quoteMade(c).at,
      closedAt: c.quoteClosedAt,
      lostReason: quoteLostReasonLabel(c.quoteLostReason),
      followUp: when && { text: when.text, late: when.late },
      calls: c.followUpCount,
      agentName: (c.quotedBy ?? c.outcomeAgent)?.name ?? null,
      // Mesma regra do Suporte: finalizada só CEO/Gerente abrem.
      canOpen: manager || (c.status === "OPEN" && !queueBlockReason(viewer, c)),
    };
    const tabs: QuoteTab[] = open
      ? when!.due
        ? ["hoje", "abertos"]
        : ["abertos"]
      : [c.quoteStatus === "VENDIDO" ? "vendidos" : "perdidos"];
    for (const t of tabs) {
      summary[t].count++;
      summary[t].value += value ?? 0;
      if (value === null) summary[t].withoutValue++;
      // Em aberto: o retorno mais atrasado primeiro. Fechados: o último primeiro.
      byTab[t].push({ row, sortAt: open ? followUpAt.getTime() : -(c.quoteClosedAt?.getTime() ?? 0) });
    }
  }

  const tab = filters.tab ?? (summary.hoje.count > 0 ? "hoje" : "abertos");
  const sorted = byTab[tab].sort(
    (a, b) => (filters.order === "valor" ? (b.row.value ?? -1) - (a.row.value ?? -1) : 0) || a.sortAt - b.sortAt
  );
  return { tab, summary, late, rows: sorted.slice(0, QUOTE_ROWS_MAX).map((s) => s.row), total: sorted.length };
}

// Pro filtro de atendente: quem já fez algum orçamento (excluído também: os em
// aberto dele ficam com o CEO e o Gerente).
export function quoteAgents(): Promise<{ id: string; name: string }[]> {
  return prisma.user.findMany({
    where: {
      OR: [
        { quotesMade: { some: { quoteStatus: { not: null } } } },
        { conversationOutcomes: { some: { quoteStatus: { not: null }, quotedById: null } } },
      ],
    },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}
