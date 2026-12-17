import { prisma } from "@/lib/prisma";
import { closingKind } from "./closing";
import { RATING_PROMPT, isRatingPrompt } from "./inbound";
import { overdueConversations, recentMessages, withWaitingSince } from "./queue";

// Métricas de atendimento do WhatsApp (whatsapp/metricas/page.tsx) — só CEO e
// Gerente (feature whatsapp_gestao). Tudo conta a partir da meia-noite no fuso
// da loja e ignora mensagem apagada pra todos e o pedido de avaliação automático.

export type MetricsPeriod = "hoje" | "ontem" | "7d" | "30d" | "mes" | "tudo";

export const METRICS_PERIODS: { id: MetricsPeriod; label: string }[] = [
  { id: "hoje", label: "Hoje" },
  { id: "ontem", label: "Ontem" },
  { id: "7d", label: "7 dias" },
  { id: "30d", label: "30 dias" },
  { id: "mes", label: "Este mês" },
  { id: "tudo", label: "Tudo" },
];

export function parseMetricsPeriod(value: string | undefined): MetricsPeriod {
  return METRICS_PERIODS.some((p) => p.id === value) ? (value as MetricsPeriod) : "7d";
}

// en-CA dá AAAA-MM-DD: o dia de hoje no fuso da loja.
const storeDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bahia" });

// O dia (AAAA-MM-DD, fuso da loja) em que a data cai — agrupar por dia.
export function storeDayKey(date: Date): string {
  return storeDay.format(date);
}

// Data que vem na URL (AAAA-MM-DD): vale se for uma data de verdade, de 2020
// até hoje (fuso da loja). Qualquer outra coisa vira null.
export function parseStoreDay(value: string | undefined, now: Date): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  if (value < "2020-01-01" || value > storeDayKey(now)) return null;
  const [y, m, d] = value.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, d, 3));
  return storeDayKey(start) === value ? value : null;
}

// Da meia-noite do dia até a meia-noite seguinte (fuso da loja). America/Bahia
// não tem horário de verão: meia-noite lá é sempre 03:00 UTC.
export function storeDayRange(day: string): { start: Date; end: Date } {
  const [y, m, d] = day.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, d, 3));
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

// O período da tela inteira: um dos botões (?periodo=) ou as datas escolhidas
// (?de=&ate=, que ganham do botão). from/to: primeiro e último dia, fuso da loja.
export type MetricsRange = {
  id: MetricsPeriod | "datas";
  from: string;
  to: string;
  start: Date;
  // Vazio = até agora.
  end?: Date;
};

// O dia da primeira conversa do CRM: onde o "Tudo" começa. Não muda mais.
let firstDay: string | undefined;

async function firstConversationDay(today: string): Promise<string> {
  if (!firstDay) {
    const first = await prisma.conversation.aggregate({ _min: { createdAt: true } });
    if (!first._min.createdAt) return today;
    firstDay = storeDayKey(first._min.createdAt);
  }
  return firstDay;
}

export async function metricsRange(
  params: { periodo?: string; de?: string; ate?: string; dia?: string },
  now: Date
): Promise<MetricsRange> {
  const today = storeDayKey(now);
  const daysAgo = (n: number) => storeDayKey(new Date(now.getTime() - n * 86_400_000));
  const range = (id: MetricsRange["id"], from: string, to: string): MetricsRange => ({
    id,
    from,
    to,
    start: storeDayRange(from).start,
    ...(to < today ? { end: storeDayRange(to).end } : {}),
  });

  // "dia": link salvo de quando o filtro era de um dia só.
  const from = parseStoreDay(params.de ?? params.dia, now);
  const to = parseStoreDay(params.ate ?? params.dia, now);
  if (from || to) {
    const [a, b] = [from ?? to!, to ?? today].sort();
    // Antes da primeira conversa não tem nada: não desenha anos de dias vazios.
    const first = await firstConversationDay(today);
    return range("datas", a < first && first <= b ? first : a, b);
  }

  const period = parseMetricsPeriod(params.periodo);
  if (period === "hoje") return range(period, today, today);
  if (period === "ontem") return range(period, daysAgo(1), daysAgo(1));
  if (period === "7d") return range(period, daysAgo(6), today);
  if (period === "30d") return range(period, daysAgo(29), today);
  if (period === "mes") return range(period, `${today.slice(0, 8)}01`, today);
  return range(period, await firstConversationDay(today), today);
}

// --- Tempo de resposta ----------------------------------------------------------

export type MetricMessage = {
  conversationId: string;
  customerId: string;
  direction: string;
  body: string;
  originalBody: string | null;
  mediaType: string | null;
  createdAt: Date;
  senderId: string | null;
};

// Uma vez que o cliente ficou esperando: da primeira mensagem dele depois da
// nossa última até a nossa próxima. answeredBy null + answeredAt preenchido =
// respondido pelo celular pareado. answeredAt null = ninguém respondeu (ainda
// esperando, ou a conversa foi finalizada sem resposta).
export type ResponseEpisode = {
  conversationId: string;
  askedAt: Date;
  answeredAt: Date | null;
  answeredBy: string | null;
};

// Mensagens ordenadas por conversa e hora. Agradecimento não abre espera (é a
// mesma regra da faixa vermelha — needsReply); o pedido de avaliação fecha a
// espera sem contar como resposta.
export function responseEpisodes(messages: MetricMessage[]): ResponseEpisode[] {
  const episodes: ResponseEpisode[] = [];
  let open: ResponseEpisode | null = null;
  let conversationId: string | null = null;

  for (const m of messages) {
    if (m.conversationId !== conversationId) {
      if (open) episodes.push(open);
      open = null;
      conversationId = m.conversationId;
    }
    if (m.direction === "IN") {
      if (!open && closingKind(m.body, m.mediaType) !== "thanks") {
        open = { conversationId: m.conversationId, askedAt: m.createdAt, answeredAt: null, answeredBy: null };
      }
    } else if (open) {
      if (!isRatingPrompt(m)) {
        open.answeredAt = m.createdAt;
        open.answeredBy = m.senderId;
      }
      episodes.push(open);
      open = null;
    }
  }
  if (open) episodes.push(open);
  return episodes;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// "< 1 min", "3 min", "1 h 20 min", "2 dias".
export function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "< 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${String(minutes % 60).padStart(2, "0")} min` : `${hours} h`;
  const days = Math.round(hours / 24);
  return `${days} dia${days === 1 ? "" : "s"}`;
}

// --- Números da tela ------------------------------------------------------------

// Quem respondeu pelo celular pareado (sem atendente logado no CRM).
export const PHONE_AGENT = "celular";

export type AgentMetrics = {
  id: string; // id do usuário ou PHONE_AGENT
  name: string;
  customers: number; // clientes diferentes que receberam resposta dele no período
  conversations: number; // atendimentos (o mesmo cliente pode ter mais de um)
  sent: number;
  resolved: number;
  medianResponseMs: number | null;
  transfers: number;
  assignedNow: number;
  ratingAvg: number | null;
  ratingCount: number;
};

export type SupportMetrics = {
  waitingNow: number;
  assignedNow: number;
  overdueNow: number;
  customersServed: number;
  newConversations: number;
  resolved: number;
  received: number;
  sent: number;
  medianResponseMs: number | null;
  answeredWithinHourPct: number | null;
  ratingAvg: number | null;
  ratingCount: number;
  agents: AgentMetrics[];
};

// Quanto antes do período ainda carrega mensagens: pra saber se o cliente que
// escreveu no primeiro dia já vinha esperando de antes (aí não conta).
const LOOKBACK_MS = 7 * 86_400_000;
// E quanto depois, num período que já acabou: quem escreveu no fim do último dia
// e foi respondido na manhã seguinte.
const LOOKAHEAD_MS = 86_400_000;

// Texto acima disso nunca é "obrigado" (closingKind só olha até 60 letras):
// não precisa vir do banco.
const SHORT_TEXT_MAX = 200;

// As mensagens do período (com a folga acima) só com o que a conta usa. Antes vinha
// o texto inteiro de todas — no "30 dias" eram dezenas de milhares de
// mensagens, e a tela demorava a abrir. Agora o texto só vem quando importa:
// mensagem curta do cliente (pra reconhecer o "obrigado") e o pedido de
// avaliação nosso (que não conta como resposta). O resto chega vazio.
async function loadMetricMessages(from: Date, to: Date): Promise<MetricMessage[]> {
  const rows = await prisma.$queryRaw<Omit<MetricMessage, "originalBody">[]>`
    SELECT m."conversationId", c."customerId", m.direction, m."mediaType", m."createdAt", m."senderId",
      CASE
        WHEN m.direction = 'IN' AND char_length(btrim(m.body)) <= ${SHORT_TEXT_MAX} THEN m.body
        WHEN m.direction <> 'IN' AND COALESCE(m."originalBody", m.body) = ${RATING_PROMPT} THEN ${RATING_PROMPT}
        ELSE ''
      END AS body
    FROM "Message" m
    JOIN "Conversation" c ON c.id = m."conversationId"
    WHERE m."deletedAt" IS NULL
      AND m."createdAt" >= (${from}::timestamptz AT TIME ZONE 'UTC')
      AND m."createdAt" < (${to}::timestamptz AT TIME ZONE 'UTC')
    ORDER BY m."conversationId", m."createdAt"`;
  return rows.map((r) => ({ ...r, originalBody: null }));
}

// Conversas abertas com a última mensagem (quem falou por último). Em duas
// consultas: o include do Prisma com take lia todas as mensagens de todas as
// conversas abertas (mesmo problema que deixava o Suporte lento).
async function loadOpenConversations() {
  const open = await prisma.conversation.findMany({
    where: { status: "OPEN" },
    select: { id: true, status: true, assignedToId: true },
  });
  const last = await recentMessages(
    open.map((c) => c.id),
    1
  );
  return open.map((c) => ({ ...c, messages: last.get(c.id) ?? [] }));
}

// Lê todas as mensagens do período (2 s ou mais em "30 dias"), e a tela recarrega
// a cada marcação: sem guardar o resultado, a venda que acabou de ser marcada
// esperava essa conta terminar. Então vale por 30 s (ou 10x o que demorou, pra
// não pesar no WhatsApp); depois disso ainda mostra o que tem enquanto calcula o
// novo por trás, e só espera se já venceu há 2 min (tela que ninguém abria). Em
// memória: uma réplica só.
const METRICS_FRESH_MS = 30_000;
const METRICS_REST_FACTOR = 10;
const METRICS_STALE_MS = 2 * 60_000;
const METRICS_KEEP_MS = 30 * 60_000;
type CachedMetrics = { at: number; took: number; value?: SupportMetrics; pending?: Promise<SupportMetrics> };
const metricsCache = new Map<string, CachedMetrics>();

export function cachedSupportMetrics(range: MetricsRange, now = new Date()): Promise<SupportMetrics> {
  const key = `${range.from}:${range.end ? range.to : "agora"}`;
  const entry: CachedMetrics = metricsCache.get(key) ?? { at: 0, took: 0 };
  metricsCache.set(key, entry);
  const expiredFor = now.getTime() - entry.at - Math.max(METRICS_FRESH_MS, entry.took * METRICS_REST_FACTOR);
  if (entry.value && expiredFor < 0) return Promise.resolve(entry.value);
  if (!entry.pending) {
    // Períodos que ninguém abre mais não ficam ocupando memória.
    for (const [k, e] of metricsCache) {
      if (e !== entry && !e.pending && now.getTime() - e.at > METRICS_KEEP_MS) metricsCache.delete(k);
    }
    entry.pending = loadSupportMetrics(range, now)
      .then((value) => {
        entry.value = value;
        entry.at = now.getTime();
        entry.took = Date.now() - now.getTime();
        return value;
      })
      .finally(() => {
        entry.pending = undefined;
      });
    // Se ninguém estiver esperando, o erro não pode derrubar o servidor; a
    // próxima recarga tenta de novo.
    entry.pending.catch((e) => console.error("[metricas] falhou ao calcular", e));
  }
  return entry.value && expiredFor < METRICS_STALE_MS ? Promise.resolve(entry.value) : entry.pending;
}

export async function loadSupportMetrics(
  { start, end }: { start: Date; end?: Date },
  now = new Date()
): Promise<SupportMetrics> {
  const since = { gte: start, ...(end ? { lt: end } : {}) };
  // Sem fim: um pouco além de agora, pra entrar o que chegar durante a conta.
  const until = end ? new Date(end.getTime() + LOOKAHEAD_MS) : new Date(now.getTime() + LOOKAHEAD_MS);

  const [messages, newConversations, resolvedBy, transfersBy, ratingsBy, assignedBy, openConversations] =
    await Promise.all([
      loadMetricMessages(new Date(start.getTime() - LOOKBACK_MS), until),
      prisma.conversation.count({ where: { createdAt: since } }),
      prisma.conversation.groupBy({ by: ["resolvedById"], where: { resolvedAt: since }, _count: { _all: true } }),
      prisma.conversationTransfer.groupBy({ by: ["byUserId"], where: { createdAt: since }, _count: { _all: true } }),
      prisma.rating.groupBy({ by: ["agentId"], where: { createdAt: since }, _avg: { score: true }, _count: { _all: true } }),
      prisma.conversation.groupBy({ by: ["assignedToId"], where: { status: "OPEN" }, _count: { _all: true } }),
      loadOpenConversations(),
    ]);

  const inPeriod = (d: Date) => d >= start && (!end || d < end);
  const agentKey = (senderId: string | null) => senderId ?? PHONE_AGENT;

  // Mensagens e clientes atendidos (por quem respondeu).
  let received = 0;
  let sent = 0;
  const served = new Set<string>();
  const sentBy = new Map<string, number>();
  const servedBy = new Map<string, { customers: Set<string>; conversations: Set<string> }>();
  for (const m of messages) {
    if (!inPeriod(m.createdAt)) continue;
    if (m.direction === "IN") {
      received++;
      continue;
    }
    if (isRatingPrompt(m)) continue;
    sent++;
    served.add(m.customerId);
    const key = agentKey(m.senderId);
    sentBy.set(key, (sentBy.get(key) ?? 0) + 1);
    if (!servedBy.has(key)) servedBy.set(key, { customers: new Set(), conversations: new Set() });
    servedBy.get(key)!.customers.add(m.customerId);
    servedBy.get(key)!.conversations.add(m.conversationId);
  }

  // Tempo de resposta: só as esperas que começaram no período e foram respondidas.
  const answered = responseEpisodes(messages).filter((e) => inPeriod(e.askedAt) && e.answeredAt);
  const waitMs = (e: ResponseEpisode) => e.answeredAt!.getTime() - e.askedAt.getTime();
  const waitsBy = new Map<string, number[]>();
  for (const e of answered) {
    const key = agentKey(e.answeredBy);
    if (!waitsBy.has(key)) waitsBy.set(key, []);
    waitsBy.get(key)!.push(waitMs(e));
  }

  const resolvedMap = new Map(resolvedBy.map((r) => [r.resolvedById, r._count._all]));
  const transfersMap = new Map(transfersBy.map((t) => [t.byUserId, t._count._all]));
  const ratingsMap = new Map(ratingsBy.map((r) => [r.agentId, r]));
  const assignedMap = new Map(assignedBy.map((a) => [a.assignedToId, a._count._all]));

  // Entra no ranking quem fez alguma coisa no período ou está com cliente agora.
  const ids = new Set<string>([
    ...sentBy.keys(),
    ...[...resolvedMap.keys(), ...transfersMap.keys(), ...ratingsMap.keys(), ...assignedMap.keys()].filter(
      (id): id is string => Boolean(id)
    ),
  ]);
  const users = await prisma.user.findMany({
    where: { id: { in: [...ids].filter((id) => id !== PHONE_AGENT) } },
    select: { id: true, name: true },
  });
  const names = new Map(users.map((u) => [u.id, u.name]));

  const agents: AgentMetrics[] = [...ids]
    .filter((id) => id === PHONE_AGENT || names.has(id))
    .map((id) => {
      const rating = id === PHONE_AGENT ? undefined : ratingsMap.get(id);
      return {
        id,
        name: id === PHONE_AGENT ? "Pelo celular" : names.get(id)!,
        customers: servedBy.get(id)?.customers.size ?? 0,
        conversations: servedBy.get(id)?.conversations.size ?? 0,
        sent: sentBy.get(id) ?? 0,
        resolved: id === PHONE_AGENT ? 0 : (resolvedMap.get(id) ?? 0),
        medianResponseMs: median(waitsBy.get(id) ?? []),
        transfers: id === PHONE_AGENT ? 0 : (transfersMap.get(id) ?? 0),
        assignedNow: id === PHONE_AGENT ? 0 : (assignedMap.get(id) ?? 0),
        ratingAvg: rating?._avg.score ?? null,
        ratingCount: rating?._count._all ?? 0,
      };
    })
    // Quem mais atendeu primeiro; "Pelo celular" sempre por último (não é uma
    // pessoa da equipe).
    .sort(
      (a, b) =>
        Number(a.id === PHONE_AGENT) - Number(b.id === PHONE_AGENT) ||
        b.customers - a.customers ||
        b.conversations - a.conversations ||
        b.sent - a.sent ||
        b.resolved - a.resolved
    );

  const ratingCount = ratingsBy.reduce((s, r) => s + r._count._all, 0);
  const ratingSum = ratingsBy.reduce((s, r) => s + (r._avg.score ?? 0) * r._count._all, 0);
  const waits = answered.map(waitMs);

  return {
    waitingNow: openConversations.filter((c) => !c.assignedToId).length,
    assignedNow: openConversations.filter((c) => c.assignedToId).length,
    overdueNow: overdueConversations(await withWaitingSince(openConversations), now).length,
    customersServed: served.size,
    newConversations,
    resolved: resolvedBy.reduce((s, r) => s + r._count._all, 0),
    received,
    sent,
    medianResponseMs: median(waits),
    answeredWithinHourPct: waits.length ? Math.round((waits.filter((w) => w <= 3_600_000).length / waits.length) * 100) : null,
    ratingAvg: ratingCount ? ratingSum / ratingCount : null,
    ratingCount,
    agents,
  };
}
