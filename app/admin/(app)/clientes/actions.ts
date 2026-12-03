"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAnyFeature, requireFeature } from "@/lib/session";
import { renewCustomerReferral } from "@/lib/referral-audit";
import { normalizePhone } from "@/lib/phone";
import { hasBairro } from "@/lib/customers/contact";

function str(formData: FormData, key: string) {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

// Input de <input type="date"> vem como "YYYY-MM-DD"; ancoramos ao meio-dia
// local pra não correr risco de virar o dia anterior/seguinte por fuso.
function parseDateInput(raw: string): Date | null {
  return raw ? new Date(`${raw}T12:00:00`) : null;
}

export async function createCustomer(formData: FormData) {
  await requireFeature("clientes");

  const name = str(formData, "name");
  const phone = normalizePhone(str(formData, "phone"));
  const bairro = str(formData, "bairro");
  if (!name || !phone || !bairro) {
    throw new Error("Nome, telefone e bairro são obrigatórios.");
  }

  const referredById = str(formData, "referredById");

  const customer = await prisma.customer.create({
    data: {
      name,
      phone,
      bairro,
      email: str(formData, "email") || null,
      document: str(formData, "document") || null,
      address: str(formData, "address") || null,
      city: str(formData, "city") || "",
      notes: str(formData, "notes") || null,
      referredById: referredById || undefined,
      // Indicação vale 30 dias a partir do cadastro (lib/referral.ts).
      referredAt: referredById ? new Date() : undefined,
      birthday: parseDateInput(str(formData, "birthday")),
      faseObra: str(formData, "faseObra") || null,
    },
  });

  revalidatePath("/admin/clientes");
  redirect(`/admin/clientes/${customer.id}`);
}

export async function updateCustomer(customerId: string, formData: FormData) {
  await requireFeature("clientes");

  const name = str(formData, "name");
  const phone = normalizePhone(str(formData, "phone"));
  const bairro = str(formData, "bairro");
  if (!name || !phone || !bairro) {
    throw new Error("Nome, telefone e bairro são obrigatórios.");
  }

  const referredById = str(formData, "referredById");

  // Telefone trocado: o @lid guardado era do número antigo e, se ficasse, as
  // mensagens do CRM continuariam indo pra aquela conta (ver recipientJids em
  // lib/whatsapp/client.ts). A próxima mensagem do cliente grava o novo.
  const current = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { phone: true, referredById: true },
  });
  const phoneChanged = current?.phone !== phone;
  // Trocou (ou pôs) o indicador: é uma indicação nova, vale 30 dias a partir de
  // agora. Mesmo indicador: a data continua (renovar é pelo botão).
  const referrerChanged = (current?.referredById ?? "") !== referredById;

  await prisma.customer.update({
    where: { id: customerId },
    data: {
      name,
      phone,
      ...(phoneChanged ? { whatsappLid: null } : {}),
      // Contato do WhatsApp com o cadastro completado vira cliente.
      ...(hasBairro(bairro) ? { isContact: false } : {}),
      bairro,
      email: str(formData, "email") || null,
      document: str(formData, "document") || null,
      address: str(formData, "address") || null,
      city: str(formData, "city") || "",
      notes: str(formData, "notes") || null,
      referredById: referredById || null,
      ...(referrerChanged ? { referredAt: referredById ? new Date() : null } : {}),
      birthday: parseDateInput(str(formData, "birthday")),
      faseObra: str(formData, "faseObra") || null,
    },
  });

  revalidatePath("/admin/clientes");
  revalidatePath(`/admin/clientes/${customerId}`);
  redirect(`/admin/clientes/${customerId}`);
}

// Indicador avisou que continua indicando esse cliente: mais 30 dias de
// cashback a partir de agora. Botão na tela do cliente e na do indicador.
export async function renewReferralAction(customerId: string) {
  const session = await requireAnyFeature(["clientes", "indicadores"]);
  const partnerId = await renewCustomerReferral(session, customerId);

  revalidatePath(`/admin/clientes/${customerId}`);
  if (partnerId) revalidatePath(`/admin/indicadores/${partnerId}`);
}
