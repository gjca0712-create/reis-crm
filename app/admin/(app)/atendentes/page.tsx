import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireCeo } from "@/lib/session";
import { formatDate } from "@/lib/format";
import { ROLE_LABELS } from "@/lib/constants";
import { sectorLabel } from "@/lib/whatsapp/sectors";
import { Card } from "@/components/ui/Card";
import { NovoUsuarioForm } from "./NovoUsuarioForm";

export default async function AtendentesPage() {
  await requireCeo();

  const [users, ratingStats] = await Promise.all([
    prisma.user.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.rating.groupBy({ by: ["agentId"], _avg: { score: true }, _count: { _all: true } }),
  ]);

  const statsByAgent = new Map(ratingStats.filter((r) => r.agentId).map((r) => [r.agentId as string, r]));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-ink-primary">Atendentes</h1>
        <p className="text-sm text-ink-muted mt-0.5">Usuários da equipe e desempenho no atendimento</p>
      </div>

      <Card className="p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-ink-muted border-b border-border bg-surface-raised/40">
                <th className="font-medium py-3 px-5">Nome</th>
                <th className="font-medium py-3 px-4">E-mail</th>
                <th className="font-medium py-3 px-4">Perfil</th>
                <th className="font-medium py-3 px-4">Setor</th>
                <th className="font-medium py-3 px-4">Avaliação média</th>
                <th className="font-medium py-3 px-4">Desde</th>
                <th className="font-medium py-3 px-4">Permissões</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const stats = statsByAgent.get(u.id);
                return (
                  <tr key={u.id} className="border-b border-border/60 last:border-0">
                    <td className="py-3 px-5 text-ink-primary font-medium">{u.name}</td>
                    <td className="py-3 px-4 text-ink-secondary">{u.email}</td>
                    <td className="py-3 px-4 text-ink-secondary">{ROLE_LABELS[u.role] ?? u.role}</td>
                    <td className="py-3 px-4 text-ink-secondary">{u.sector ? sectorLabel(u.sector) : "—"}</td>
                    <td className="py-3 px-4 text-ink-primary tabular-nums">
                      {stats && stats._avg.score ? `${stats._avg.score.toFixed(1)} ★ (${stats._count._all})` : "—"}
                    </td>
                    <td className="py-3 px-4 text-ink-muted tabular-nums">{formatDate(u.createdAt)}</td>
                    <td className="py-3 px-4">
                      {u.role === "CEO" ? (
                        <span className="text-ink-muted">—</span>
                      ) : (
                        <Link href={`/admin/atendentes/${u.id}`} className="text-gold-400 hover:underline">
                          {u.featureOverrides ? "Personalizado" : "Padrão do perfil"}
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Novo usuário">
        <NovoUsuarioForm />
      </Card>
    </div>
  );
}
