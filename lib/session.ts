import { cache } from "react";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME, verifySessionToken, type SessionPayload } from "./auth";
import { prisma } from "./prisma";
import { DELETED_ROLE, type Role } from "./constants";
import { canAccess, defaultRouteFor, resolveFeatures, type Feature } from "./permissions";

// Uma consulta só por carregamento de tela (layout + página).
const loadSessionUser = cache((id: string) =>
  prisma.user.findUnique({ where: { id }, select: { name: true, role: true, featureOverrides: true } })
);

// Só o token, sem ir no banco: pra rota chamada o tempo todo que não devolve
// dado nenhum (/api/whatsapp/versao). No resto, getSession.
export async function getTokenSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

// O token dura 30 dias, então o usuário é conferido no banco: excluído perde o
// acesso na hora, e nome/perfil trocados valem sem sair e entrar de novo.
export async function getSession(): Promise<SessionPayload | null> {
  const session = await getTokenSession();
  if (!session) return null;
  const user = await loadSessionUser(session.userId);
  if (!user || user.role === DELETED_ROLE) return null;
  return { ...session, name: user.name, role: user.role as Role };
}

// Busca as permissões efetivas direto no banco em vez de confiar só no que
// está gravado no token (que dura 30 dias) — assim, quando o CEO restringe ou
// libera uma tela pra alguém, o efeito é imediato, não só no próximo login.
export async function getSessionFeatures(session: SessionPayload): Promise<Feature[]> {
  const user = await loadSessionUser(session.userId);
  if (!user) return [];
  return resolveFeatures(user.role as Role, user.featureOverrides);
}

// Para páginas de gestão de equipe (criar usuário, editar permissões) restritas
// ao CEO — checagem de role, não de feature (ver CEO_ONLY_FEATURES em permissions.ts).
export async function requireCeo(): Promise<SessionPayload> {
  const session = await getSession();
  if (!session || session.role !== "CEO") {
    redirect("/admin/dashboard");
  }
  return session;
}

// Guarda genérica por permissão — usar no topo de toda página/server action
// que não seja liberada pra todo mundo. Manda quem não tem acesso pra primeira
// tela que ele consegue ver, em vez de sempre /dashboard.
export async function requireFeature(feature: Feature): Promise<SessionPayload> {
  const session = await getSession();
  if (!session) {
    redirect("/admin/login");
  }
  const features = await getSessionFeatures(session);
  if (!canAccess(features, feature)) {
    redirect(defaultRouteFor(features, session.role));
  }
  return session;
}

// Igual requireFeature, mas basta ter uma das telas (ação que aparece em mais
// de uma tela, ex.: renovar indicação em Clientes e em Indicadores).
export async function requireAnyFeature(features: Feature[]): Promise<SessionPayload> {
  const session = await getSession();
  if (!session) {
    redirect("/admin/login");
  }
  const mine = await getSessionFeatures(session);
  if (!features.some((f) => canAccess(mine, f))) {
    redirect(defaultRouteFor(mine, session.role));
  }
  return session;
}

// Telas liberadas pra toda a equipe (ex.: chat interno) — só exige estar logado.
export async function requireSession(): Promise<SessionPayload> {
  const session = await getSession();
  if (!session) redirect("/admin/login");
  return session;
}
