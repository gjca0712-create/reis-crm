import { storeDayKey } from "./erp/period";

// Indicação vale por período: o indicador ganha cashback das compras do
// cliente indicado nos 30 dias depois da indicação. Passou disso, só volta a
// contar se o indicador avisar que continua indicando esse cliente — aí a
// indicação é renovada (Customer.referredAt = dia da renovação) e vale mais
// 30 dias. Usado no servidor (lib/sales.ts) e na tela (SaleForm), sem prisma.
export const REFERRAL_DAYS = 30;

const DAY_MS = 86_400_000;

type ReferralInfo = { referredAt: Date | string | null; createdAt: Date | string };

// Número do dia no calendário da loja — compara dias, não horas (venda das 9h
// do 30º dia ainda conta, mesmo a indicação tendo sido feita às 15h).
function storeDayNumber(date: Date): number {
  return Math.round(Date.parse(`${storeDayKey(date)}T00:00:00Z`) / DAY_MS);
}

// Começo da indicação atual. Cliente indicado antes de existir a data guardada
// (referredAt vazio) conta a partir do cadastro.
export function referralStart(customer: ReferralInfo): Date {
  return new Date(customer.referredAt ?? customer.createdAt);
}

// Último dia em que a indicação ainda vale.
export function referralValidUntil(customer: ReferralInfo): Date {
  return new Date(referralStart(customer).getTime() + REFERRAL_DAYS * DAY_MS);
}

// A compra feita nesse dia ainda conta pro indicador?
export function referralActiveOn(customer: ReferralInfo, date: Date = new Date()): boolean {
  return storeDayNumber(date) - storeDayNumber(referralStart(customer)) <= REFERRAL_DAYS;
}
