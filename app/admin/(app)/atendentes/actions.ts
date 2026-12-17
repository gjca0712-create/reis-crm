"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { requireCeo } from "@/lib/session";
import { customizableFeaturesFor, defaultFeaturesFor, type Feature } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";
import { clearLoginAttempts } from "@/lib/rateLimit";
import { DELETED_ROLE, type Role } from "@/lib/constants";
import { isSectorId } from "@/lib/whatsapp/sectors";
import { refreshSupport } from "@/lib/whatsapp/live";

function str(formData: FormData, key: string) {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

const VALID_ROLES: Role[] = ["CEO", "GERENTE", "VENDEDOR", "ATENDENTE"];

// Excluído (DELETED_ROLE) conta como inexistente: editar perfil ou senha dele
// por uma tela aberta de antes devolveria o acesso.
function findActiveUser(id: string) {
  return prisma.user.findFirst({ where: { id, role: { not: DELETED_ROLE } } });
}

// Setor do WhatsApp Suporte (lib/whatsapp/sectors.ts); vazio/inválido = sem setor.
function sectorFrom(formData: FormData): string | null {
  const sector = str(formData, "sector");
  return isSectorId(sector) ? sector : null;
}

export async function createAgent(formData: FormData) {
  const ceo = await requireCeo();

  const name = str(formData, "name");
  const email = str(formData, "email").toLowerCase();
  const password = str(formData, "password");
  const role = str(formData, "role") || "ATENDENTE";
  const sector = sectorFrom(formData);

  if (!name || !email || !password) {
    throw new Error("Nome, e-mail e senha são obrigatórios.");
  }
  if (password.length < 6) {
    throw new Error("A senha precisa ter pelo menos 6 caracteres.");
  }

  if (!VALID_ROLES.includes(role as Role)) {
    throw new Error("Perfil inválido.");
  }

  // Telas marcadas no cadastro. Igual ao padrão do perfil = "Padrão do perfil"
  // (acompanha telas novas do perfil); diferente = lista personalizada.
  let features: Feature[] | null = null;
  if (role !== "CEO") {
    const selected = customizableFeaturesFor(role as Role).filter((f) => formData.get(f) === "on") as Feature[];
    if (selected.length === 0) {
      throw new Error("Marque pelo menos uma tela pra esse usuário.");
    }
    const padrao = defaultFeaturesFor(role as Role);
    const igualPadrao = selected.length === padrao.length && selected.every((f) => padrao.includes(f));
    features = igualPadrao ? null : selected;
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new Error("Já existe um usuário com esse e-mail.");
  }

  const passwordHash = await hashPassword(password);
  const created = await prisma.user.create({
    data: { name, email, passwordHash, role, sector, ...(features ? { featureOverrides: features } : {}) },
  });

  await logAudit({
    actor: ceo,
    action: "user.create",
    targetId: created.id,
    targetLabel: created.email,
    details: { name, role, sector, telas: features ?? "padrão do perfil" },
  });

  revalidatePath("/admin/atendentes");
  redirect("/admin/atendentes");
}

// Salva a lista personalizada de telas que esse usuário específico pode ver,
// substituindo o padrão do perfil (role) dele. "atendentes"/"auditoria" nunca
// são aceitos aqui mesmo que alguém manipule o form manualmente — só quem já é
// CEO tem essas telas, e isso é decidido pelo role, não por essa lista (ver
// permissions.ts).
export async function updatePermissions(formData: FormData) {
  const ceo = await requireCeo();

  const userId = str(formData, "userId");
  if (!userId) throw new Error("Usuário não informado.");
  if (userId === ceo.userId) {
    throw new Error("Você não pode editar suas próprias permissões.");
  }

  const user = await findActiveUser(userId);
  if (!user) throw new Error("Usuário não encontrado.");
  if (user.role === "CEO") {
    throw new Error("Permissões de outro CEO não podem ser restringidas por aqui.");
  }

  const selected = customizableFeaturesFor(user.role as Role).filter((f) => formData.get(f) === "on") as Feature[];
  // Sem nenhuma tela o usuário entra e cai de volta no login.
  if (selected.length === 0) {
    throw new Error("Marque pelo menos uma tela pra esse usuário.");
  }

  await prisma.user.update({ where: { id: userId }, data: { featureOverrides: selected } });

  await logAudit({
    actor: ceo,
    action: "user.permissions_update",
    targetId: user.id,
    targetLabel: user.email,
    details: { before: user.featureOverrides ?? null, after: selected },
  });

  revalidatePath(`/admin/atendentes/${userId}`);
  revalidatePath("/admin/atendentes");
}

// Volta esse usuário a usar o padrão de telas do perfil dele (role), apagando
// qualquer personalização feita antes.
export async function resetPermissions(formData: FormData) {
  const ceo = await requireCeo();

  const userId = str(formData, "userId");
  if (!userId) throw new Error("Usuário não informado.");
  if (userId === ceo.userId) {
    throw new Error("Você não pode editar suas próprias permissões.");
  }

  const user = await findActiveUser(userId);
  if (!user) throw new Error("Usuário não encontrado.");

  await prisma.user.update({ where: { id: userId }, data: { featureOverrides: Prisma.JsonNull } });

  await logAudit({
    actor: ceo,
    action: "user.permissions_reset",
    targetId: user.id,
    targetLabel: user.email,
    details: { before: user.featureOverrides ?? null },
  });

  revalidatePath(`/admin/atendentes/${userId}`);
  revalidatePath("/admin/atendentes");
}

// Edita nome/e-mail/perfil de um usuário existente. Impede que o próprio CEO
// tire seu papel de CEO por aqui — isso o trancaria fora da gestão de equipe
// pra sempre (ninguém mais poderia devolver o acesso).
export async function updateUserInfo(formData: FormData) {
  const ceo = await requireCeo();

  const userId = str(formData, "userId");
  const name = str(formData, "name");
  const email = str(formData, "email").toLowerCase();
  const roleInput = str(formData, "role");
  const sector = sectorFrom(formData);

  if (!userId) throw new Error("Usuário não informado.");
  if (!name || !email) throw new Error("Nome e e-mail são obrigatórios.");

  const user = await findActiveUser(userId);
  if (!user) throw new Error("Usuário não encontrado.");

  const role: Role = VALID_ROLES.includes(roleInput as Role) ? (roleInput as Role) : (user.role as Role);

  if (userId === ceo.userId && role !== "CEO") {
    throw new Error("Você não pode remover seu próprio papel de CEO.");
  }

  if (email !== user.email) {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new Error("Já existe um usuário com esse e-mail.");
  }

  await prisma.user.update({ where: { id: userId }, data: { name, email, role, sector } });

  await logAudit({
    actor: ceo,
    action: "user.update",
    targetId: user.id,
    targetLabel: email,
    details: {
      before: { name: user.name, email: user.email, role: user.role, sector: user.sector },
      after: { name, email, role, sector },
    },
  });

  revalidatePath(`/admin/atendentes/${userId}`);
  revalidatePath("/admin/atendentes");
}

// Exclui um usuário: perde o acesso na hora (getSession confere no banco), some
// das listas, e as conversas em aberto dele voltam pra fila. A linha continua no
// banco (DELETED_ROLE) pro nome ficar no histórico e nas vendas que marcou. O
// e-mail é liberado pra poder cadastrar de novo; o original fica na Auditoria.
export type DeleteUserResult = { error: string } | undefined;

export async function deleteUser(_prev: DeleteUserResult, formData: FormData): Promise<DeleteUserResult> {
  const ceo = await requireCeo();

  const userId = str(formData, "userId");
  if (userId === ceo.userId) return { error: "Você não pode excluir o seu próprio usuário." };
  const user = userId ? await findActiveUser(userId) : null;
  if (!user) return { error: "Esse usuário não foi encontrado ou já foi excluído." };

  const passwordHash = await hashPassword(randomUUID());
  const [, released] = await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: {
        role: DELETED_ROLE,
        email: `excluido-${user.id}@excluido.invalid`,
        passwordHash,
        sector: null,
        featureOverrides: Prisma.JsonNull,
      },
    }),
    prisma.conversation.updateMany({
      where: { assignedToId: user.id, status: { not: "RESOLVED" } },
      data: { assignedToId: null },
    }),
  ]);

  await logAudit({
    actor: ceo,
    action: "user.delete",
    targetId: user.id,
    targetLabel: user.email,
    details: { name: user.name, role: user.role, conversas: released.count },
  });

  refreshSupport();
  revalidatePath("/admin/atendentes");
}

// Redefine a senha de um usuário (ex: ele esqueceu e não existe fluxo de "recuperar
// senha" por e-mail nesse CRM). O valor da senha nunca entra no log de auditoria.
export async function resetUserPassword(formData: FormData) {
  const ceo = await requireCeo();

  const userId = str(formData, "userId");
  const password = str(formData, "password");

  if (!userId) throw new Error("Usuário não informado.");
  if (password.length < 6) {
    throw new Error("A senha precisa ter pelo menos 6 caracteres.");
  }

  const user = await findActiveUser(userId);
  if (!user) throw new Error("Usuário não encontrado.");

  const passwordHash = await hashPassword(password);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  // Senha nova destrava o login na hora (sem esperar os 15 min da trava).
  clearLoginAttempts(user.email);

  await logAudit({
    actor: ceo,
    action: "user.password_reset",
    targetId: user.id,
    targetLabel: user.email,
  });

  revalidatePath(`/admin/atendentes/${userId}`);
}
