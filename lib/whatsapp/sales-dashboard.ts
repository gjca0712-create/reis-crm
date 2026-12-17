import { prisma } from "@/lib/prisma";
import { storeDayKey } from "./metrics";
import { WHATSAPP_LINES, whatsappLineLabel } from "./lines";
import { QUOTE_LOST_REASONS, followUpLabel, quoteMade } from "./outcome";
import type { QuoteFunnel } from "./outcome-report";

// Vendas pelo WhatsApp (whatsapp/vendas): quanto a equipe vendeu pelo
// WhatsApp, comparado com o período anterior, quem mais vende e os
// orçamentos — os do período e os em aberto agora (dinheiro na mesa).
// Mesma regra das Métricas (lib/whatsapp/outcome-report.ts), pros números
// baterem: a venda conta no dia em que foi marcada (outcomeAt; conversa antiga
// sem essa data usa a da abertura) e fica com o atendente creditado
// (outcomeAgentId — quem mandou pro Financeiro, se foi pra lá). O orçamento
// conta no dia em que foi feito, pra quem fez (quoteMade), mesmo virando venda.

export type SalesPeriod = "hoje" | "7d" | "30d" | "mes" | "mes-passado";

export const SALES_PERIODS: { id: SalesPeriod; label: string }[] = [
  { id: "hoje", label: "Hoje" },
  { id: "7d", label: "7 dias" },
  { id: "30d", label: "30 dias" },
  { id: "mes", label: "Este mês" },
  { id: "mes-passado", label: "Mês passado" },
];

export function parseSalesPeriod(value: string | undefined): SalesPeriod {
  return SALES_PERIODS.some((p) => p.id === value) ? (value as SalesPeriod) : "30d";
}

// O período e o anterior, do mesmo tamanho, pra comparar. Mês em andamento
// compara com o mesmo pedaço do mês passado (1º até o mesmo ponto).
export type SalesRange = {
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  // "novembro" no mês passado; null nos outros (a tela mostra as datas).
  monthName: string | null;
  compareLabel: string;
};

const DAY_MS = 86_400_000;
const monthFormat = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" });

export function salesRange(period: SalesPeriod, now: Date): SalesRange {
  const [y, m, d] = storeDayKey(now).split("-").map(Number);
  // Meia-noite na loja (America/Bahia, sem horário de verão: 03:00 UTC). Mês e
  // dia podem passar do limite (dia 0, mês 0) — o Date.UTC acerta.
  const midnight = (month: number, day: number) => new Date(Date.UTC(y, month - 1, day, 3));
  const ago = (date: Date, ms: number) => new Date(date.getTime() - ms);

  if (period === "hoje") {
    const start = midnight(m, d);
    return { start, end: now, prevStart: ago(start, DAY_MS), prevEnd: ago(now, DAY_MS), monthName: null, compareLabel: "vs. ontem até esta hora" };
  }
  if (period === "7d" || period === "30d") {
    const days = period === "7d" ? 7 : 30;
    const start = midnight(m, d - days + 1);
    const span = days * DAY_MS;
    return {
      start,
      end: now,
      prevStart: ago(start, span),
      prevEnd: ago(now, span),
      monthName: null,
      compareLabel: `vs. os ${days} dias anteriores`,
    };
  }
  if (period === "mes") {
    const start = midnight(m, 1);
    const prevStart = midnight(m - 1, 1);
    const prevEnd = new Date(Math.min(prevStart.getTime() + (now.getTime() - start.getTime()), start.getTime()));
    return { start, end: now, prevStart, prevEnd, monthName: null, compareLabel: "vs. o mesmo período do mês passado" };
  }
  const start = midnight(m - 1, 1);
  const prevStart = midnight(m - 2, 1);
  return {
    start,
    end: midnight(m, 1),
    prevStart,
    prevEnd: start,
    monthName: monthFormat.format(start),
    compareLabel: `vs. ${monthFormat.format(prevStart)}`,
  };
}

export type SellerSales = {
  // null = venda sem atendente (o usuário foi apagado).
  id: string | null;
  name: string;
  sales: number;
  soldValue: number;
  // Vendas sem o valor (de antes do valor ser obrigatório): fora do R$.
  withoutValue: number;
  // Atendimentos com resultado marcado (Venda, Orçamento ou Informação).
  marked: number;
  quotes: number;
  quotesWon: number;
  // Orçamentos dele em aberto agora (não depende do período).
  openQuotes: number;
  openQuotesValue: number;
};

export type SaleRow = {
  id: string;
  number: number;
  customerName: string;
  agentName: string | null;
  value: number | null;
  at: Date;
  // Era orçamento e virou venda.
  fromQuote: boolean;
};

export type OpenQuoteRow = {
  id: string;
  number: number;
  customerName: string;
  agentName: string | null;
  value: number | null;
  followUp: string | null;
  late: boolean;
  calls: number;
};

export type SalesDashboard = {
  soldValue: number;
  sales: number;
  withoutValue: number;
  // Ticket médio só das vendas com valor. null = nenhuma.
  ticket: number | null;
  prev: { soldValue: number; sales: number; ticket: number | null };
  // Um por dia do período, do mais antigo pro último (AAAA-MM-DD, fuso da loja).
  days: { day: string; value: number; count: number }[];
  byLine: { id: string; label: string; value: number; count: number }[];
  quotes: QuoteFunnel;
  // withoutValue: orçamentos sem R$ (o valor do orçamento é opcional) — ficam
  // fora do value.
  open: { count: number; value: number; withoutValue: number; late: number; top: OpenQuoteRow[] };
  recent: SaleRow[];
  // Ranking de todo mundo, mesmo com o filtro de vendedor (pra comparar).
  sellers: SellerSales[];
  // Vendedor do filtro (?vendedor=), se existe.
  seller: { id: string; name: string } | null;
};

// Orçamentos de maior valor na lista "em aberto".
const TOP_OPEN_QUOTES = 8;

const toNumber = (v: { toString(): string } | null) => (v === null ? null : Number(v));

function inPeriod(start: Date, end: Date) {
  return {
    OR: [{ outcomeAt: { gte: start, lt: end } }, { outcomeAt: null, createdAt: { gte: start, lt: end } }],
  };
}

export async function loadSalesDashboard(
  range: SalesRange,
  sellerId: string | null,
  now = new Date()
): Promise<SalesDashboard> {
  const [conversations, prevSales, openQuotes, sellerUser] = await Promise.all([
    prisma.conversation.findMany({
      where: {
        OR: [
          { outcome: { not: null }, ...inPeriod(range.start, range.end) },
          { quoteStatus: { not: null }, quotedAt: { gte: range.start, lt: range.end } },
        ],
      },
      select: {
        id: true,
        number: true,
        line: true,
        customer: { select: { name: true } },
        outcome: true,
        outcomeAgentId: true,
        outcomeAt: true,
        outcomeValue: true,
        quoteStatus: true,
        quoteLostReason: true,
        quotedAt: true,
        quotedById: true,
        followUpAt: true,
        createdAt: true,
      },
    }),
    prisma.conversation.findMany({
      where: { outcome: "VENDA", ...inPeriod(range.prevStart, range.prevEnd) },
      select: { outcomeAgentId: true, outcomeValue: true },
    }),
    prisma.conversation.findMany({
      where: { quoteStatus: "ABERTO" },
      select: {
        id: true,
        number: true,
        customer: { select: { name: true } },
        outcomeAgentId: true,
        outcomeValue: true,
        followUpAt: true,
        followUpCount: true,
      },
    }),
    sellerId ? prisma.user.findUnique({ where: { id: sellerId }, select: { id: true, name: true } }) : null,
  ]);

  // O mesmo atendimento pode ter sido orçamento num dia e venda em outro (e de
  // pessoas diferentes): cada um entra se o dia dele for do período.
  const has = (date: Date) => date >= range.start && date < range.end;
  const rows = conversations.filter((c) => c.outcome !== "ORCAMENTO" && has(c.outcomeAt ?? c.createdAt));
  const quoteRows = conversations
    .filter((c) => c.quoteStatus || c.outcome === "ORCAMENTO")
    .map((c) => ({ ...c, made: quoteMade(c) }))
    .filter((c) => has(c.made.at));

  const agentIds = new Set<string>();
  for (const r of [...rows, ...openQuotes]) if (r.outcomeAgentId) agentIds.add(r.outcomeAgentId);
  for (const q of quoteRows) if (q.made.agentId) agentIds.add(q.made.agentId);
  const users = await prisma.user.findMany({ where: { id: { in: [...agentIds] } }, select: { id: true, name: true } });
  const nameOf = (id: string | null) => (id ? (users.find((u) => u.id === id)?.name ?? null) : null);

  // --- Ranking (sempre a equipe toda) ---
  const bySeller = new Map<string | null, SellerSales>();
  const sellerRow = (id: string | null) => {
    let row = bySeller.get(id);
    if (!row) {
      row = {
        id,
        name: nameOf(id) ?? "Sem atendente",
        sales: 0,
        soldValue: 0,
        withoutValue: 0,
        marked: 0,
        quotes: 0,
        quotesWon: 0,
        openQuotes: 0,
        openQuotesValue: 0,
      };
      bySeller.set(id, row);
    }
    return row;
  };
  for (const r of rows) {
    const row = sellerRow(r.outcomeAgentId);
    row.marked++;
    if (r.outcome === "VENDA") {
      row.sales++;
      if (r.outcomeValue === null) row.withoutValue++;
      else row.soldValue += Number(r.outcomeValue);
    }
  }
  const resultOwner = new Map(rows.map((r) => [r.id, r.outcomeAgentId]));
  for (const q of quoteRows) {
    const row = sellerRow(q.made.agentId);
    row.quotes++;
    if (q.quoteStatus === "VENDIDO") row.quotesWon++;
    // Orçamento e venda da mesma pessoa no mesmo atendimento: marcado uma vez só.
    if (!resultOwner.has(q.id) || resultOwner.get(q.id) !== q.made.agentId) row.marked++;
  }
  for (const q of openQuotes) {
    const row = sellerRow(q.outcomeAgentId);
    row.openQuotes++;
    row.openQuotesValue += toNumber(q.outcomeValue) ?? 0;
  }
  const sellers = [...bySeller.values()].sort(
    (a, b) =>
      b.soldValue - a.soldValue ||
      b.sales - a.sales ||
      b.openQuotesValue - a.openQuotesValue ||
      a.name.localeCompare(b.name, "pt-BR")
  );

  // --- O resto da tela: a loja toda ou só o vendedor do filtro ---
  const seller = sellerUser ?? null;
  const mine = <T extends { outcomeAgentId: string | null }>(list: T[]) =>
    seller ? list.filter((r) => r.outcomeAgentId === seller.id) : list;
  const scoped = mine(rows);
  const saleRows = scoped.filter((r) => r.outcome === "VENDA");

  const withValue = saleRows.filter((r) => r.outcomeValue !== null);
  const soldValue = withValue.reduce((s, r) => s + Number(r.outcomeValue), 0);
  const prevScoped = mine(prevSales);
  const prevWithValue = prevScoped.filter((r) => r.outcomeValue !== null);
  const prevValue = prevWithValue.reduce((s, r) => s + Number(r.outcomeValue), 0);

  const days = new Map<string, { value: number; count: number }>();
  const last = Math.min(range.end.getTime() - 1, now.getTime());
  for (let t = range.start.getTime(); t <= last; t += DAY_MS) days.set(storeDayKey(new Date(t)), { value: 0, count: 0 });
  const lines = new Map<string, { value: number; count: number }>(WHATSAPP_LINES.map((l) => [l.id, { value: 0, count: 0 }]));
  for (const r of saleRows) {
    const value = toNumber(r.outcomeValue) ?? 0;
    const day = days.get(storeDayKey(r.outcomeAt ?? r.createdAt));
    if (day) {
      day.value += value;
      day.count++;
    }
    let line = lines.get(r.line);
    if (!line) lines.set(r.line, (line = { value: 0, count: 0 }));
    line.value += value;
    line.count++;
  }

  // Orçamentos do período — igual ao "Orçamentos que viraram venda" das Métricas.
  const today = storeDayKey(now);
  const quotes: QuoteFunnel = { made: 0, madeValue: 0, won: 0, wonValue: 0, lost: 0, open: 0, openValue: 0, late: 0, lostReasons: [] };
  const lostBy = new Map<string, number>();
  for (const r of quoteRows) {
    if (seller && r.made.agentId !== seller.id) continue;
    const amount = toNumber(r.outcomeValue) ?? 0;
    quotes.made++;
    quotes.madeValue += amount;
    if (r.quoteStatus === "VENDIDO") {
      quotes.won++;
      quotes.wonValue += amount;
    } else if (r.quoteStatus === "PERDIDO") {
      quotes.lost++;
      const reason = r.quoteLostReason ?? "OUTRO";
      lostBy.set(reason, (lostBy.get(reason) ?? 0) + 1);
    } else {
      quotes.open++;
      quotes.openValue += amount;
      if (r.followUpAt && storeDayKey(r.followUpAt) < today) quotes.late++;
    }
  }
  quotes.lostReasons = QUOTE_LOST_REASONS.map((r) => ({ id: r.id, label: r.label, count: lostBy.get(r.id) ?? 0 }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);

  // Em aberto agora: o dinheiro que ainda pode entrar, o maior primeiro.
  const openScoped = mine(openQuotes);
  const openRows: OpenQuoteRow[] = openScoped
    .map((q) => {
      const label = q.followUpAt ? followUpLabel(q.followUpAt, now) : null;
      return {
        id: q.id,
        number: q.number,
        customerName: q.customer.name,
        agentName: nameOf(q.outcomeAgentId),
        value: toNumber(q.outcomeValue),
        followUp: label?.text ?? null,
        late: label?.late ?? false,
        calls: q.followUpCount,
      };
    })
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.number - b.number);

  return {
    soldValue,
    sales: saleRows.length,
    withoutValue: saleRows.length - withValue.length,
    ticket: withValue.length ? soldValue / withValue.length : null,
    prev: {
      soldValue: prevValue,
      sales: prevScoped.length,
      ticket: prevWithValue.length ? prevValue / prevWithValue.length : null,
    },
    days: [...days].map(([day, d]) => ({ day, ...d })),
    byLine: [...lines]
      .map(([id, l]) => ({ id, label: whatsappLineLabel(id), ...l }))
      .filter((l) => l.count > 0),
    quotes,
    open: {
      count: openRows.length,
      value: openRows.reduce((s, q) => s + (q.value ?? 0), 0),
      withoutValue: openRows.filter((q) => q.value === null).length,
      late: openRows.filter((q) => q.late).length,
      top: openRows.slice(0, TOP_OPEN_QUOTES),
    },
    recent: saleRows
      .map((r) => ({
        id: r.id,
        number: r.number,
        customerName: r.customer.name,
        agentName: nameOf(r.outcomeAgentId),
        value: toNumber(r.outcomeValue),
        at: r.outcomeAt ?? r.createdAt,
        fromQuote: r.quoteStatus === "VENDIDO",
      }))
      .sort((a, b) => b.at.getTime() - a.at.getTime()),
    sellers,
    seller,
  };
}
