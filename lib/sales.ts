import { prisma } from "@/lib/prisma";
import { calcPoints, calcCashback } from "@/lib/calculations";
import { referralActiveOn } from "@/lib/referral";

export type SaleItemInput = { productName: string; quantity: number; unitPrice: number };

// O que aconteceu com a indicação nessa venda:
// - "primeira": cliente sem indicador; quem foi escolhido passa a ser o
//   indicador dele (vale 30 dias a partir dessa venda).
// - "renovada": o indicador avisou que continua indicando; vale mais 30 dias.
// - "valendo": dentro dos 30 dias da indicação.
// - "vencida": passou dos 30 dias e ninguém renovou; venda sem cashback.
export type SaleReferral = "primeira" | "renovada" | "valendo" | "vencida" | null;

// Lógica central de gravação de uma venda — usada tanto pelo formulário interno
// (vendas/actions.ts) quanto pela API pública do site (api/site/pedidos). O
// cashback só existe quando há indicador; o site não escolhe indicador.
//
// `partnerId` só diz que a venda deve passar pela indicação: o indicador é
// sempre o do cadastro do cliente (Customer.referredById); `partnerId` só vira
// indicador quando o cliente ainda não tem um. O cashback só sai se a indicação
// vale na data da venda (lib/referral.ts) ou se `renewReferral`.
export async function recordSale(params: {
  customerId: string;
  partnerId?: string | null;
  renewReferral?: boolean;
  items: SaleItemInput[];
  notes?: string | null;
  date?: Date;
  deliveryStatus?: string;
}) {
  const { customerId, items, notes = null, date = new Date(), deliveryStatus = "SEPARACAO" } = params;

  const total = Math.round(items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0) * 100) / 100;
  const pointsEarned = calcPoints(total);

  const result = await prisma.$transaction(async (tx) => {
    let partnerId: string | null = null;
    let referral: SaleReferral = null;
    const customerData: { referredById?: string; referredAt?: Date } = {};

    if (params.partnerId) {
      const customer = await tx.customer.findUniqueOrThrow({
        where: { id: customerId },
        select: { referredById: true, referredAt: true, createdAt: true },
      });
      if (!customer.referredById) {
        partnerId = params.partnerId;
        referral = "primeira";
        customerData.referredById = partnerId;
        customerData.referredAt = date;
      } else if (params.renewReferral) {
        partnerId = customer.referredById;
        referral = "renovada";
        customerData.referredAt = date;
      } else if (referralActiveOn(customer, date)) {
        partnerId = customer.referredById;
        referral = "valendo";
      } else {
        referral = "vencida";
      }
    }

    const cashbackAmount = partnerId ? calcCashback(total) : 0;

    const sale = await tx.sale.create({
      data: {
        customerId,
        partnerId: partnerId ?? undefined,
        total,
        notes,
        pointsEarned,
        cashbackAmount,
        deliveryStatus,
        date,
      },
    });

    await tx.saleItem.createMany({
      data: items.map((item) => ({
        saleId: sale.id,
        productName: item.productName,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        subtotal: Math.round(item.quantity * item.unitPrice * 100) / 100,
      })),
    });

    // Comprou: se era contato do WhatsApp (Customer.isContact), passa a cliente.
    await tx.customer.update({
      where: { id: customerId },
      data: { loyaltyPoints: { increment: pointsEarned }, isContact: false, ...customerData },
    });

    await tx.loyaltyTransaction.create({
      data: { customerId, points: pointsEarned, type: "EARNED", reference: `Compra #${sale.id.slice(-6)}` },
    });

    if (partnerId && cashbackAmount > 0) {
      await tx.partner.update({
        where: { id: partnerId },
        data: { cashbackBalance: { increment: cashbackAmount } },
      });
      await tx.cashbackTransaction.create({
        data: { partnerId, amount: cashbackAmount, type: "EARNED", saleId: sale.id },
      });
    }

    return { sale, partnerId, cashbackAmount, referral };
  });

  return { ...result, total, pointsEarned };
}
