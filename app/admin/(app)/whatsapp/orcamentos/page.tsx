import Link from "next/link";
import { requireFeature } from "@/lib/session";
import { formatCurrency, formatDate } from "@/lib/format";
import { canManageQueue } from "@/lib/whatsapp/message-permissions";
import { loadQueueViewer } from "@/lib/whatsapp/queue";
import {
  QUOTE_PERIODS,
  QUOTE_TABS,
  loadQuotesBoard,
  quoteAgents,
  type QuoteRow,
  type QuoteTab,
  type QuoteTabSummary,
} from "@/lib/whatsapp/quotes-board";
import { Card } from "@/components/ui/Card";
import { PageAutoRefresh } from "@/components/layout/PageAutoRefresh";
import { resultsVersion } from "@/lib/whatsapp/live";
import { QuoteActions, QuoteValue, ReopenQuote } from "@/components/whatsapp/QuoteActions";

type Params = { situacao?: string; q?: string; atendente?: string; ordem?: string; dias?: string };

const PERIOD_LABELS: Record<number, string> = { 30: "Últimos 30 dias", 90: "Últimos 90 dias", 365: "Último ano" };

const EMPTY: Record<QuoteTab, string> = {
  hoje: "Nenhum retorno pra hoje.",
  abertos: "Nenhum orçamento em aberto. Eles aparecem aqui quando a conversa é marcada como Orçamento no Suporte.",
  vendidos: "Nenhum orçamento virou venda nesse período.",
  perdidos: "Nenhum orçamento perdido nesse período.",
};

// Orçamentos marcados nas conversas do WhatsApp, num lugar só: o que tem que
// retornar hoje, o que está em aberto, o que virou venda e o que não fechou.
// O atendente só vê os que ele mesmo marcou (loadQuotesBoard).
export default async function OrcamentosPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireFeature("whatsapp_suporte");
  // Antes das consultas: o que marcarem durante elas entra na próxima recarga.
  const version = resultsVersion();
  const manager = canManageQueue(session.role);
  const params = await searchParams;
  const q = params.q?.trim() ?? "";
  const agentId = manager ? params.atendente || null : null;
  const order = params.ordem === "valor" ? "valor" : "data";
  const days = QUOTE_PERIODS.find((d) => String(d) === params.dias) ?? 30;
  const requestedTab = QUOTE_TABS.find((t) => t.id === params.situacao)?.id ?? null;

  const viewer = await loadQueueViewer(session);
  const [board, filterAgents] = await Promise.all([
    loadQuotesBoard(viewer, { tab: requestedTab, q, agentId, order, days }),
    manager ? quoteAgents() : [],
  ]);
  const { tab } = board;
  const closed = tab === "vendidos" || tab === "perdidos";

  // Trocar de situação mantém a busca e os filtros.
  const tabHref = (id: QuoteTab) => {
    const search = new URLSearchParams({ situacao: id });
    if (q) search.set("q", q);
    if (agentId) search.set("atendente", agentId);
    if (order === "valor") search.set("ordem", "valor");
    if (days !== 30) search.set("dias", String(days));
    return `/admin/whatsapp/orcamentos?${search}`;
  };
  const hasFilters = Boolean(q || agentId || order === "valor" || days !== 30);

  const inputClass =
    "w-full rounded-lg bg-page border border-border px-3 py-2.5 text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-gold-400/50";

  return (
    <div className="space-y-6">
      <PageAutoRefresh version={version} />
      <div>
        <h1 className="text-xl font-semibold text-ink-primary">Orçamentos</h1>
        <p className="text-sm text-ink-muted mt-0.5">
          {manager ? "Marcados pela equipe" : "Só os que você marcou"} nas conversas do WhatsApp
        </p>
      </div>

      <nav className="grid grid-cols-2 xl:grid-cols-4 gap-4" aria-label="Situação">
        {QUOTE_TABS.map((t) => (
          <TabTile
            key={t.id}
            href={tabHref(t.id)}
            label={t.label}
            summary={board.summary[t.id]}
            active={t.id === tab}
            note={
              t.id === "hoje"
                ? board.late > 0
                  ? `${board.late} atrasado${board.late === 1 ? "" : "s"}`
                  : null
                : t.id === "abertos"
                  ? null
                  : PERIOD_LABELS[days].toLowerCase()
            }
            alert={t.id === "hoje" && board.late > 0}
          />
        ))}
      </nav>

      <Card>
        {/* key: trocar de situação ou limpar recomeça os campos (defaultValue). */}
        <form key={tabHref(tab)} method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="situacao" value={tab} />
          <div className="flex-1 min-w-[200px]">
            <label htmlFor="q" className="block text-xs text-ink-muted mb-1.5">
              Buscar
            </label>
            <input
              id="q"
              type="text"
              name="q"
              defaultValue={q}
              placeholder="Nome, telefone ou nº do atendimento"
              className={inputClass}
            />
          </div>
          {manager && (
            <div className="min-w-[160px]">
              <label htmlFor="atendente" className="block text-xs text-ink-muted mb-1.5">
                Atendente
              </label>
              <select id="atendente" name="atendente" defaultValue={agentId ?? ""} className={inputClass}>
                <option value="">Todos</option>
                {filterAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="min-w-[160px]">
            <label htmlFor="ordem" className="block text-xs text-ink-muted mb-1.5">
              Ordem
            </label>
            <select id="ordem" name="ordem" defaultValue={order} className={inputClass}>
              <option value="data">{closed ? "Fechados por último" : "Retorno mais antigo"}</option>
              <option value="valor">Maior valor</option>
            </select>
          </div>
          {closed ? (
            <div className="min-w-[160px]">
              <label htmlFor="dias" className="block text-xs text-ink-muted mb-1.5">
                Fechados em
              </label>
              <select id="dias" name="dias" defaultValue={String(days)} className={inputClass}>
                {QUOTE_PERIODS.map((d) => (
                  <option key={d} value={d}>
                    {PERIOD_LABELS[d]}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            days !== 30 && <input type="hidden" name="dias" value={days} />
          )}
          <button
            type="submit"
            className="rounded-lg bg-gold-400 text-page font-medium text-sm px-5 py-2.5 hover:bg-gold-300 transition-colors"
          >
            Filtrar
          </button>
          {hasFilters && (
            <Link
              href={`/admin/whatsapp/orcamentos?situacao=${tab}`}
              className="text-sm text-ink-muted hover:text-ink-primary px-2 py-2.5"
            >
              Limpar
            </Link>
          )}
        </form>
      </Card>

      <Card className="p-0 overflow-hidden">
        {board.rows.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-ink-muted">
            {q || agentId ? "Nenhum orçamento com esse filtro." : EMPTY[tab]}
          </p>
        ) : (
          <ul className="divide-y divide-border/60">
            {board.rows.map((row) => (
              <QuoteItem key={row.id} row={row} tab={tab} showAgent={manager} />
            ))}
          </ul>
        )}
        {board.total > board.rows.length && (
          <p className="border-t border-border/60 px-5 py-3 text-xs text-ink-muted">
            Mostrando {board.rows.length} de {board.total}. Use a busca ou os filtros pra achar os outros.
          </p>
        )}
      </Card>
    </div>
  );
}

function TabTile({
  href,
  label,
  summary,
  active,
  note,
  alert,
}: {
  href: string;
  label: string;
  summary: QuoteTabSummary;
  active: boolean;
  note: string | null;
  alert: boolean;
}) {
  const details = [
    summary.value > 0 ? formatCurrency(summary.value) : null,
    summary.withoutValue > 0 ? `${summary.withoutValue} sem valor` : null,
  ].filter(Boolean);
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "page" : undefined}
      className={`rounded-2xl border p-4 transition-colors ${
        active ? "border-gold-400/50 bg-gold-400/10" : "border-border bg-surface hover:border-border-strong"
      }`}
    >
      <span className={`text-sm ${active ? "text-gold-400 font-medium" : "text-ink-secondary"}`}>{label}</span>
      <span className="mt-1 flex flex-wrap items-baseline gap-x-2">
        <span className="text-2xl font-semibold text-ink-primary tabular-nums">{summary.count}</span>
        {note && <span className={`text-xs ${alert ? "text-status-critical" : "text-ink-muted"}`}>{note}</span>}
      </span>
      {details.length > 0 && (
        <span className="mt-1 block text-xs text-ink-muted tabular-nums">{details.join(" · ")}</span>
      )}
    </Link>
  );
}

function QuoteItem({ row, tab, showAgent }: { row: QuoteRow; tab: QuoteTab; showAgent: boolean }) {
  const open = tab === "hoje" || tab === "abertos";
  const name = (
    <>
      {row.customerName} <span className="text-ink-muted font-normal">#{row.number}</span>
    </>
  );
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">
      <div className="min-w-[220px] flex-1">
        <p className="font-medium text-ink-primary">
          {row.canOpen ? (
            <Link href={`/admin/whatsapp/suporte?c=${row.id}`} className="hover:text-gold-400 hover:underline">
              {name}
            </Link>
          ) : (
            name
          )}
        </p>
        <p className="mt-0.5 text-xs text-ink-muted">
          Feito em {formatDate(row.quotedAt)}
          {showAgent && ` · ${row.agentName ?? "sem atendente"}`}
          {row.calls > 0 && ` · já chamado ${row.calls}×`}
        </p>
        <p className="mt-0.5 text-xs text-ink-secondary">
          {row.followUp ? (
            <span className={row.followUp.late ? "text-status-critical" : undefined}>Retorno: {row.followUp.text}</span>
          ) : tab === "vendidos" ? (
            <>Virou venda em {row.closedAt && formatDate(row.closedAt)}</>
          ) : (
            <>
              {row.lostReason ?? "Sem motivo"} · {row.closedAt && formatDate(row.closedAt)}
            </>
          )}
        </p>
      </div>
      <div className="min-w-[120px] text-ink-primary">
        {open ? (
          <QuoteValue id={row.id} value={row.value} />
        ) : row.value !== null ? (
          <span className="font-semibold tabular-nums">{formatCurrency(row.value)}</span>
        ) : (
          <span className="text-sm text-ink-muted">sem valor</span>
        )}
      </div>
      {open ? (
        <QuoteActions id={row.id} customerId={row.customerId} value={row.value} look="crm" />
      ) : (
        tab === "perdidos" && <ReopenQuote id={row.id} />
      )}
    </li>
  );
}
