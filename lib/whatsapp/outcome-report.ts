import { prisma } from "@/lib/prisma";
import { storeDayKey } from "./metrics";
import {
  QUOTE_LOST_REASONS,
  emptyOutcomeCounts,
  isConversationOutcome,
  outcomeTotal,
  type OutcomeCounts,
  type QuoteLostReason,
} from "./outcome";

// Relatório "Resultado dos atendimentos" (whatsapp/metricas): quantas vendas,
// orçamentos e informações, no geral, por dia e por atendente, e quantos
// orçamentos viraram venda. Cada atendimento entra uma vez só, com o resultado
// e a situação do orçamento que tem hoje, no dia em que:
// - o resultado foi marcado (outcomeAt; orçamento que virou venda conta no dia
//   da venda) — a venda marcada hoje numa conversa aberta ontem é de hoje;
// - foi finalizado, quando ficou sem marcação (resolvedAt);
// - abriu, quando ainda está em andamento (createdAt).
// Conversa antiga sem essas datas usa a da abertura.

export type AgentOutcomes = {
  id: string;
  name: string;
  counts: OutcomeCounts;
  // Finalizou sem marcar o resultado.
  unmarked: number;
  // Está com ele, ainda sem resultado (não conta como falta: pode marcar).
  inProgress: number;
  soldValue: number; // R$ das conversas marcadas Venda
  // Vendas sem o valor (de antes do valor ser obrigatório): ficam fora do R$.
  salesWithoutValue: number;
  quotes: number; // orçamentos feitos (inclui os que já viraram venda)
  quotesWon: number;
};

// Venda marcada sem valor, pra abrir a conversa e completar.
export type SaleWithoutValue = {
  id: string;
  number: number;
  customerName: string;
  agentName: string | null;
  day: string; // AAAA-MM-DD, fuso da loja
};

export type QuoteFunnel = {
  made: number;
  madeValue: number;
  won: number;
  wonValue: number;
  lost: number;
  open: number;
  openValue: number;
  // Em aberto com o dia do retorno já passado.
  late: number;
  lostReasons: { id: QuoteLostReason; label: string; count: number }[];
};

export type OutcomeReport = {
  total: OutcomeCounts;
  // R$ marcado nas vendas e nos orçamentos (Informação não tem valor).
  value: { VENDA: number; ORCAMENTO: number };
  marked: number;
  // Finalizados sem resultado marcado.
  unmarked: number;
  // Em aberto e sem resultado ainda (com alguém ou na espera).
  inProgress: number;
  quotes: QuoteFunnel;
  salesWithoutValue: SaleWithoutValue[];
  // Um por dia do período, do mais antigo pro de hoje (AAAA-MM-DD, fuso da loja).
  days: { day: string; counts: OutcomeCounts }[];
  agents: AgentOutcomes[];
};

// range: o período da tela (start até agora) ou um dia só (start/end do
// storeDayRange, com o filtro de dia da seção).
export async function loadOutcomeReport(
  range: { start: Date; end?: Date },
  now = new Date()
): Promise<OutcomeReport> {
  const { start, end } = range;
  const inRange = end ? { gte: start, lt: end } : { gte: start };
  const conversations = await prisma.conversation.findMany({
    where: {
      OR: [
        { outcome: { not: null }, outcomeAt: inRange },
        { outcome: { not: null }, outcomeAt: null, createdAt: inRange },
        { outcome: null, status: "OPEN", createdAt: inRange },
        { outcome: null, status: { not: "OPEN" }, resolvedAt: inRange },
        { outcome: null, status: { not: "OPEN" }, resolvedAt: null, createdAt: inRange },
      ],
    },
    select: {
      id: true,
      number: true,
      customer: { select: { name: true } },
      status: true,
      outcome: true,
      outcomeAgentId: true,
      outcomeAt: true,
      outcomeValue: true,
      quoteStatus: true,
      quoteLostReason: true,
      followUpAt: true,
      assignedToId: true,
      resolvedById: true,
      createdAt: true,
    },
  });

  const days = new Map<string, OutcomeCounts>();
  const last = Math.min(end ? end.getTime() - 1 : Infinity, now.getTime());
  for (let t = start.getTime(); t <= last; t += 86_400_000) days.set(storeDayKey(new Date(t)), emptyOutcomeCounts());
  const today = storeDayKey(now);

  const total = emptyOutcomeCounts();
  const value = { VENDA: 0, ORCAMENTO: 0 };
  let unmarked = 0;
  let inProgress = 0;
  const quotes: QuoteFunnel = {
    made: 0,
    madeValue: 0,
    won: 0,
    wonValue: 0,
    lost: 0,
    open: 0,
    openValue: 0,
    late: 0,
    lostReasons: [],
  };
  const lostBy = new Map<string, number>();
  const missing: (Omit<SaleWithoutValue, "agentName"> & { agentId: string | null })[] = [];
  const byAgent = new Map<string, Omit<AgentOutcomes, "id" | "name">>();
  const agentRow = (id: string) => {
    let row = byAgent.get(id);
    if (!row) {
      row = {
        counts: emptyOutcomeCounts(),
        unmarked: 0,
        inProgress: 0,
        soldValue: 0,
        salesWithoutValue: 0,
        quotes: 0,
        quotesWon: 0,
      };
      byAgent.set(id, row);
    }
    return row;
  };

  for (const c of conversations) {
    const amount = c.outcomeValue === null ? 0 : Number(c.outcomeValue);
    if (isConversationOutcome(c.outcome)) {
      total[c.outcome]++;
      if (c.outcome !== "INFORMACAO") value[c.outcome] += amount;
      const dayKey = storeDayKey(c.outcomeAt ?? c.createdAt);
      const day = days.get(dayKey);
      if (day) day[c.outcome]++;
      const noValue = c.outcome === "VENDA" && c.outcomeValue === null;
      if (noValue) {
        missing.push({ id: c.id, number: c.number, customerName: c.customer.name, agentId: c.outcomeAgentId, day: dayKey });
      }
      if (c.outcomeAgentId) {
        const row = agentRow(c.outcomeAgentId);
        row.counts[c.outcome]++;
        if (c.outcome === "VENDA") row.soldValue += amount;
        if (noValue) row.salesWithoutValue++;
      }
    } else if (c.status === "OPEN") {
      inProgress++;
      if (c.assignedToId) agentRow(c.assignedToId).inProgress++;
    } else {
      unmarked++;
      if (c.resolvedById) agentRow(c.resolvedById).unmarked++;
    }

    if (c.quoteStatus) {
      quotes.made++;
      quotes.madeValue += amount;
      const row = c.outcomeAgentId ? agentRow(c.outcomeAgentId) : null;
      if (row) row.quotes++;
      if (c.quoteStatus === "VENDIDO") {
        quotes.won++;
        quotes.wonValue += amount;
        if (row) row.quotesWon++;
      } else if (c.quoteStatus === "PERDIDO") {
        quotes.lost++;
        const reason = c.quoteLostReason ?? "OUTRO";
        lostBy.set(reason, (lostBy.get(reason) ?? 0) + 1);
      } else {
        quotes.open++;
        quotes.openValue += amount;
        if (c.followUpAt && storeDayKey(c.followUpAt) < today) quotes.late++;
      }
    }
  }
  quotes.lostReasons = QUOTE_LOST_REASONS.map((r) => ({ id: r.id, label: r.label, count: lostBy.get(r.id) ?? 0 }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);

  const users = await prisma.user.findMany({
    where: { id: { in: [...byAgent.keys()] } },
    select: { id: true, name: true },
  });
  const agents: AgentOutcomes[] = users
    .map((u) => ({ id: u.id, name: u.name, ...byAgent.get(u.id)! }))
    // Quem mais vendeu primeiro (em quantidade, depois em R$); empate: quem
    // mais marcou, depois o nome.
    .sort(
      (a, b) =>
        b.counts.VENDA - a.counts.VENDA ||
        b.soldValue - a.soldValue ||
        outcomeTotal(b.counts) - outcomeTotal(a.counts) ||
        a.name.localeCompare(b.name, "pt-BR")
    );

  return {
    total,
    value,
    marked: outcomeTotal(total),
    unmarked,
    inProgress,
    quotes,
    salesWithoutValue: missing
      .map(({ agentId, ...sale }) => ({
        ...sale,
        agentName: (agentId && users.find((u) => u.id === agentId)?.name) || null,
      }))
      .sort((a, b) => b.day.localeCompare(a.day)),
    days: [...days].map(([day, counts]) => ({ day, counts })),
    agents,
  };
}
