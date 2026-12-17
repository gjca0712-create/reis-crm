import { prisma } from "@/lib/prisma";
import { storeDayKey } from "./metrics";
import {
  QUOTE_LOST_REASONS,
  emptyOutcomeCounts,
  outcomeTotal,
  quoteMade,
  type ConversationOutcome,
  type OutcomeCounts,
  type QuoteLostReason,
} from "./outcome";

// Relatório "Resultado dos atendimentos" (whatsapp/metricas): quantas vendas,
// orçamentos e informações, no geral, por dia e por atendente, e quantos
// orçamentos viraram venda. O que conta, em que dia e pra quem:
// - Venda e Informação: no dia em que foram marcadas (outcomeAt), pra quem está
//   no resultado — a venda marcada hoje numa conversa aberta ontem é de hoje;
// - Orçamento: no dia em que foi feito, pra quem fez (quoteMade), e continua
//   contando se virar venda. Aí o mesmo atendimento conta um orçamento e uma
//   venda, cada um no seu dia e no nome de quem fez;
// - sem marcação: no dia em que foi finalizado (resolvedAt);
// - em andamento: no dia em que abriu (createdAt).
// Conversa antiga sem essas datas usa a da abertura.

export type AgentOutcomes = {
  id: string;
  name: string;
  // Vendas e informações marcadas, e orçamentos feitos (inclui os que já
  // viraram venda).
  counts: OutcomeCounts;
  // Atendimentos marcados: o que teve orçamento e venda conta uma vez só.
  marked: number;
  // Finalizou sem marcar o resultado.
  unmarked: number;
  // Está com ele, ainda sem resultado (não conta como falta: pode marcar).
  inProgress: number;
  soldValue: number; // R$ das conversas marcadas Venda
  // Vendas sem o valor (de antes do valor ser obrigatório): ficam fora do R$.
  salesWithoutValue: number;
  quotesWon: number; // dos orçamentos dele, quantos viraram venda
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
  // Atendimentos com resultado (menos que a soma quando orçamento virou venda).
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
        { quoteStatus: { not: null }, quotedAt: inRange },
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
      quotedAt: true,
      quotedById: true,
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
  const has = (date: Date) => date >= start && (!end || date < end);

  const total = emptyOutcomeCounts();
  const value = { VENDA: 0, ORCAMENTO: 0 };
  let marked = 0;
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
        marked: 0,
        unmarked: 0,
        inProgress: 0,
        soldValue: 0,
        salesWithoutValue: 0,
        quotesWon: 0,
      };
      byAgent.set(id, row);
    }
    return row;
  };
  const add = (outcome: ConversationOutcome, at: Date, agentId: string | null) => {
    total[outcome]++;
    const day = days.get(storeDayKey(at));
    if (day) day[outcome]++;
    if (agentId) agentRow(agentId).counts[outcome]++;
  };

  for (const c of conversations) {
    const amount = c.outcomeValue === null ? 0 : Number(c.outcomeValue);
    const result = c.outcome === "VENDA" || c.outcome === "INFORMACAO" ? c.outcome : null;
    const resultAt = c.outcomeAt ?? c.createdAt;
    const made = c.quoteStatus || c.outcome === "ORCAMENTO" ? quoteMade(c) : null;
    // Quem teve resultado no período com este atendimento.
    const credited = new Set<string | null>();

    if (result && has(resultAt)) {
      credited.add(c.outcomeAgentId);
      add(result, resultAt, c.outcomeAgentId);
      if (result === "VENDA") {
        value.VENDA += amount;
        const row = c.outcomeAgentId ? agentRow(c.outcomeAgentId) : null;
        if (row) row.soldValue += amount;
        if (c.outcomeValue === null) {
          missing.push({
            id: c.id,
            number: c.number,
            customerName: c.customer.name,
            agentId: c.outcomeAgentId,
            day: storeDayKey(resultAt),
          });
          if (row) row.salesWithoutValue++;
        }
      }
    }

    if (made && has(made.at)) {
      credited.add(made.agentId);
      add("ORCAMENTO", made.at, made.agentId);
      value.ORCAMENTO += amount;
      quotes.made++;
      quotes.madeValue += amount;
      if (c.quoteStatus === "VENDIDO") {
        quotes.won++;
        quotes.wonValue += amount;
        if (made.agentId) agentRow(made.agentId).quotesWon++;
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

    if (credited.size > 0) {
      marked++;
      for (const id of credited) if (id) agentRow(id).marked++;
    } else if (!c.outcome && c.status === "OPEN") {
      inProgress++;
      if (c.assignedToId) agentRow(c.assignedToId).inProgress++;
    } else if (!c.outcome) {
      unmarked++;
      if (c.resolvedById) agentRow(c.resolvedById).unmarked++;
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
    marked,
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
