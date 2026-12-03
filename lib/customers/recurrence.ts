import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { STORE_TIMEZONE, storeDayKey } from "@/lib/erp/period";

// Recorrência de compra: de quanto em quanto tempo o cliente volta a comprar.
// Compra = venda lançada no CRM ou atendimento do WhatsApp marcado Venda (igual
// lib/customers/purchases.ts). Conta DIAS de compra: duas vendas no mesmo dia
// são uma ida à loja só.
//
// Intervalo médio = tempo entre a primeira e a última compra ÷ (dias de compra − 1).
// Atrasado = está sem comprar há mais de 1,5× o intervalo dele (e há mais de
// 15 dias) — o cliente que costumava voltar e sumiu: hora de chamar.

export type RecurrenceStatus = "uma-compra" | "em-dia" | "atrasado";

export type Recurrence = {
  dias: number; // dias diferentes com compra
  primeira: Date;
  ultima: Date;
  intervaloDias: number | null; // null = só 1 dia de compra
  proxima: Date | null; // quando deveria voltar, pelo intervalo
  diasSemComprar: number;
  status: RecurrenceStatus;
};

export const RECURRENCE_LABELS: Record<RecurrenceStatus, string> = {
  "uma-compra": "1 compra",
  "em-dia": "Em dia",
  atrasado: "Atrasado",
};

export const RECURRENCE_STATUS: Record<RecurrenceStatus, "neutral" | "good" | "warning"> = {
  "uma-compra": "neutral",
  "em-dia": "good",
  atrasado: "warning",
};

const DAY_MS = 86_400_000;
const LATE_FACTOR = 1.5;
const LATE_MIN_DAYS = 15;

// Número do dia no calendário da loja.
function dayNumber(date: Date): number {
  return Math.round(Date.parse(`${storeDayKey(date)}T00:00:00Z`) / DAY_MS);
}

// De volta pra data, ao meio-dia UTC (9h na loja): formatDate no fuso da loja
// mostra o dia certo (meia-noite UTC cairia no dia anterior).
function fromDayNumber(n: number): Date {
  return new Date(n * DAY_MS + 12 * 3_600_000);
}

function build(dias: number, first: number, last: number, today: number): Recurrence {
  const intervaloDias = dias >= 2 ? Math.max(1, Math.round((last - first) / (dias - 1))) : null;
  const diasSemComprar = Math.max(0, today - last);
  const status: RecurrenceStatus =
    intervaloDias === null
      ? "uma-compra"
      : diasSemComprar > Math.max(intervaloDias * LATE_FACTOR, LATE_MIN_DAYS)
        ? "atrasado"
        : "em-dia";
  return {
    dias,
    primeira: fromDayNumber(first),
    ultima: fromDayNumber(last),
    intervaloDias,
    proxima: intervaloDias === null ? null : fromDayNumber(last + intervaloDias),
    diasSemComprar,
    status,
  };
}

// A partir das datas das compras (ficha do cliente, que já carrega todas).
// null = nunca comprou.
export function recurrenceFromDates(dates: Date[], now: Date = new Date()): Recurrence | null {
  const days = [...new Set(dates.map(dayNumber))].sort((a, b) => a - b);
  if (days.length === 0) return null;
  return build(days.length, days[0], days[days.length - 1], dayNumber(now));
}

// Direto no banco, por cliente (só quem já comprou aparece no mapa). Sem ids =
// todos os clientes (não contatos do WhatsApp).
export async function recurrenceByCustomer(customerIds?: string[]): Promise<Map<string, Recurrence>> {
  if (customerIds && customerIds.length === 0) return new Map();
  const onlyIds = customerIds ? Prisma.sql`AND c.id IN (${Prisma.join(customerIds)})` : Prisma.empty;
  const rows = await prisma.$queryRaw<{ customerId: string; dias: number; primeira: Date; ultima: Date }[]>`
    WITH compras AS (
      SELECT s."customerId" AS cid, s.date AS d FROM "Sale" s
      UNION ALL
      SELECT v."customerId", COALESCE(v."outcomeAt", v."createdAt") FROM "Conversation" v WHERE v.outcome = 'VENDA'
    )
    SELECT c.id AS "customerId",
           COUNT(DISTINCT ((k.d AT TIME ZONE 'UTC') AT TIME ZONE ${STORE_TIMEZONE})::date)::int AS dias,
           MIN(((k.d AT TIME ZONE 'UTC') AT TIME ZONE ${STORE_TIMEZONE})::date) AS primeira,
           MAX(((k.d AT TIME ZONE 'UTC') AT TIME ZONE ${STORE_TIMEZONE})::date) AS ultima
    FROM compras k
    JOIN "Customer" c ON c.id = k.cid
    WHERE c."isContact" = false ${onlyIds}
    GROUP BY c.id`;

  // `date` do Postgres chega como meia-noite UTC do dia.
  const today = dayNumber(new Date());
  const map = new Map<string, Recurrence>();
  for (const r of rows) {
    const first = Math.round(new Date(r.primeira).getTime() / DAY_MS);
    const last = Math.round(new Date(r.ultima).getTime() / DAY_MS);
    map.set(r.customerId, build(r.dias, first, last, today));
  }
  return map;
}

// Resumo pra lista de Clientes.
export function recurrenceSummary(all: Map<string, Recurrence>) {
  const list = [...all.values()];
  const recorrentes = list.filter((r) => r.intervaloDias !== null);
  const intervals = recorrentes.map((r) => r.intervaloDias!).sort((a, b) => a - b);
  // Mediana: um cliente que comprou 2× com 1 ano de diferença não puxa a média.
  const mid = Math.floor(intervals.length / 2);
  const intervaloTipico =
    intervals.length === 0
      ? null
      : intervals.length % 2
        ? intervals[mid]
        : Math.round((intervals[mid - 1] + intervals[mid]) / 2);
  return {
    compraram: list.length,
    recorrentes: recorrentes.length,
    intervaloTipico,
    atrasados: list.filter((r) => r.status === "atrasado").length,
  };
}
