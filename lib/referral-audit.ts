import { prisma } from "./prisma";
import { logAudit } from "./audit";
import type { SessionPayload } from "./auth";

// Renovar indicação = o indicador avisou que continua indicando esse cliente.
// Fica no histórico (Auditoria) quem renovou, pra quem e quando — é o que
// libera mais 30 dias de cashback (lib/referral.ts).
export async function logReferralRenewal(
  session: SessionPayload,
  customerId: string,
  partnerId: string,
  onde: "na venda" | "no cadastro"
) {
  const [customer, partner] = await Promise.all([
    prisma.customer.findUnique({ where: { id: customerId }, select: { name: true } }),
    prisma.partner.findUnique({ where: { id: partnerId }, select: { name: true } }),
  ]);
  await logAudit({
    actor: session,
    action: "referral.renew",
    targetId: customerId,
    targetLabel: customer?.name ?? customerId,
    details: { indicador: partner?.name ?? partnerId, onde },
  });
}

// Renovação sem venda (botão na tela do cliente ou do indicador): vale 30 dias
// a partir de agora. null = cliente sem indicador.
export async function renewCustomerReferral(session: SessionPayload, customerId: string) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { referredById: true } });
  if (!customer?.referredById) return null;
  await prisma.customer.update({ where: { id: customerId }, data: { referredAt: new Date() } });
  await logReferralRenewal(session, customerId, customer.referredById, "no cadastro");
  return customer.referredById;
}
