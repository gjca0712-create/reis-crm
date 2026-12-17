import Link from "next/link";
import { ClipboardList, Percent, Receipt, Trophy, Wallet, X } from "lucide-react";
import { getSessionFeatures, requireFeature } from "@/lib/session";
import { canAccess } from "@/lib/permissions";
import { formatCurrency, formatDate } from "@/lib/format";
import { getErpDataStatus, salesSummary } from "@/lib/erp/queries";
import {
  SALES_PERIODS,
  loadSalesDashboard,
  parseSalesPeriod,
  salesRange,
  type OpenQuoteRow,
  type SaleRow,
  type SellerSales,
} from "@/lib/whatsapp/sales-dashboard";
import { Card } from "@/components/ui/Card";
import { PageAutoRefresh } from "@/components/layout/PageAutoRefresh";
import { resultsVersion } from "@/lib/whatsapp/live";
import { StatTile } from "@/components/ui/StatTile";
import { SalesByDayChart } from "@/components/whatsapp/SalesByDayChart";
import { QuoteFunnelCard } from "@/components/whatsapp/OutcomeReport";

// Vendas pelo WhatsApp: quanto a equipe vendeu pelas conversas, quem mais
// vende e os orçamentos (os do período e o dinheiro ainda em aberto). Só CEO e
// Gerente, igual às Métricas de atendimento (é supervisão da equipe). Os
// números vêm do resultado marcado na conversa — lib/whatsapp/sales-dashboard.ts.

const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const shortDateTime = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/Bahia",
});

// Variação contra o período anterior, no formato do StatTile. Sem nada antes
// não tem com o que comparar.
function change(current: number, previous: number | null, label: string) {
  if (!previous) return {};
  const diff = Math.round(((current - previous) / previous) * 100);
  return {
    delta: `${Math.abs(diff)}% ${label}`,
    deltaDirection: diff >= 0 ? ("up" as const) : ("down" as const),
  };
}

const SHOWN_SALES = 10;

export default async function VendasWhatsappPage({
  searchParams,
}: {
  searchParams: Promise<{ periodo?: string; vendedor?: string }>;
}) {
  const session = await requireFeature("whatsapp_gestao");
  // Antes das consultas: o que marcarem durante elas entra na próxima recarga.
  const version = resultsVersion();
  const sp = await searchParams;
  const period = parseSalesPeriod(sp.periodo);
  const now = new Date();
  const range = salesRange(period, now);
  const canSeeErp = canAccess(await getSessionFeatures(session), "financeiro");

  const [data, store] = await Promise.all([
    loadSalesDashboard(range, sp.vendedor || null, now),
    canSeeErp
      ? getErpDataStatus().then((s) => (s.mode === "live" ? salesSummary(range.start, range.end) : null))
      : null,
  ]);

  const href = (params: { periodo?: string; vendedor?: string | null }) => {
    const q = new URLSearchParams();
    const p = params.periodo ?? period;
    if (p !== "30d") q.set("periodo", p);
    const v = params.vendedor === undefined ? data.seller?.id : params.vendedor;
    if (v) q.set("vendedor", v);
    const s = q.toString();
    return s ? `/admin/whatsapp/vendas?${s}` : "/admin/whatsapp/vendas";
  };

  const scope = range.monthName ? `em ${range.monthName}` : period === "hoje" ? "hoje" : "no período";
  const subtitle = range.monthName
    ? `em ${range.monthName}`
    : period === "hoje"
      ? "hoje"
      : `de ${formatDate(range.start)} até agora`;
  const storeShare = store && store.receita > 0 && data.soldValue > 0 ? pct(data.soldValue, store.receita) : null;
  const teamTotal = data.sellers.reduce((s, x) => s + x.soldValue, 0);
  const multiDay = data.days.length > 1;

  const soldHint = [
    plural(data.sales, "venda", "vendas") + (data.prev.sales ? ` (antes: ${data.prev.sales})` : ""),
    storeShare !== null ? `≈ ${storeShare}% do faturamento da loja (ERP)` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-6">
      <PageAutoRefresh version={version} />
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-xl font-semibold text-ink-primary">Vendas pelo WhatsApp</h1>
          <p className="text-sm text-ink-muted mt-0.5">
            Vendas e orçamentos marcados nas conversas · {subtitle}
          </p>
        </div>
        <nav className="flex flex-wrap gap-1.5" aria-label="Período">
          {SALES_PERIODS.map((p) => (
            <Link
              key={p.id}
              href={href({ periodo: p.id })}
              aria-current={p.id === period ? "page" : undefined}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                p.id === period
                  ? "border-gold-400/40 bg-gold-400/15 text-gold-400"
                  : "border-border bg-surface text-ink-secondary hover:text-ink-primary"
              }`}
            >
              {p.label}
            </Link>
          ))}
        </nav>
      </div>

      {data.seller && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-muted">Mostrando só as vendas de</span>
          <Link
            href={href({ vendedor: null })}
            className="inline-flex items-center gap-1.5 rounded-full border border-gold-400/40 bg-gold-400/15 px-3 py-1 text-xs font-medium text-gold-400 hover:bg-gold-400/25"
            title="Ver a equipe toda"
          >
            {data.seller.name} <X className="w-3.5 h-3.5" aria-label="Tirar o filtro" />
          </Link>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatTile
          label="Vendido pelo WhatsApp"
          value={formatCurrency(data.soldValue)}
          icon={Wallet}
          hint={soldHint}
          {...change(data.soldValue, data.prev.soldValue, range.compareLabel)}
        />
        <StatTile
          label="Ticket médio"
          value={data.ticket !== null ? formatCurrency(data.ticket) : "—"}
          icon={Receipt}
          hint={
            data.withoutValue
              ? `${plural(data.withoutValue, "venda sem valor ficou", "vendas sem valor ficaram")} de fora`
              : "Valor médio de cada venda"
          }
          {...(data.ticket !== null ? change(data.ticket, data.prev.ticket, range.compareLabel) : {})}
        />
        <StatTile
          label="Orçamentos em aberto"
          value={data.open.value > 0 ? formatCurrency(data.open.value) : "—"}
          icon={ClipboardList}
          hint={[
            `${plural(data.open.count, "orçamento", "orçamentos")} agora`,
            data.open.withoutValue
              ? data.open.withoutValue === data.open.count
                ? "sem valor marcado"
                : `${data.open.withoutValue} sem valor`
              : null,
            data.open.late ? `${data.open.late} com retorno atrasado` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          className={data.open.late ? "border-status-warning/40" : undefined}
        />
        <StatTile
          label="Orçamento → venda"
          value={data.quotes.made ? `${pct(data.quotes.won, data.quotes.made)}%` : "—"}
          icon={Percent}
          hint={
            data.quotes.made
              ? `${data.quotes.won} de ${plural(data.quotes.made, "orçamento", "orçamentos")} ${scope}`
              : `Nenhum orçamento ${scope}`
          }
        />
      </div>

      <div className={`grid grid-cols-1 gap-4 ${multiDay ? "xl:grid-cols-5" : ""}`}>
        {multiDay && (
          <Card
            title="Vendido por dia"
            subtitle="R$ das vendas marcadas em cada dia"
            className="xl:col-span-3"
          >
            {data.sales ? (
              <SalesByDayChart data={data.days} />
            ) : (
              <p className="py-16 text-center text-sm text-ink-muted">Nenhuma venda {scope}.</p>
            )}
            {data.byLine.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-muted">
                {data.byLine.map((l) => (
                  <span key={l.id}>
                    {l.label}:{" "}
                    <span className="text-ink-primary font-medium tabular-nums">{formatCurrency(l.value)}</span> (
                    {plural(l.count, "venda", "vendas")})
                  </span>
                ))}
              </div>
            )}
          </Card>
        )}
        <div className={multiDay ? "xl:col-span-2" : undefined}>
          <QuoteFunnelCard quotes={data.quotes} scope={scope} compact={multiDay} />
        </div>
      </div>

      <SellerRanking
        sellers={data.sellers}
        teamTotal={teamTotal}
        selectedId={data.seller?.id ?? null}
        scope={scope}
        hrefFor={(id) => href({ vendedor: id })}
      />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <OpenQuotesCard open={data.open} showAgent={!data.seller} />
        <RecentSalesCard sales={data.recent} showAgent={!data.seller} scope={scope} />
      </div>

      <div className="text-xs text-ink-muted space-y-1 max-w-3xl">
        <p>
          <strong className="font-medium text-ink-secondary">De onde vêm os números:</strong> do resultado que o
          atendente marca na conversa do WhatsApp Suporte (Venda com o valor, ou Orçamento). A venda conta no dia em
          que foi marcada, no nome de quem marcou; se a conversa foi pro Financeiro, fica com quem mandou pra lá. O
          orçamento conta no dia em que foi feito, pra quem fez, mesmo que outro atendente venda depois. São os mesmos
          números das Métricas de atendimento.
        </p>
        <p>
          <strong className="font-medium text-ink-secondary">Conversão:</strong> vendas ÷ atendimentos em que o
          vendedor marcou um resultado (Venda, Orçamento ou Informação).
        </p>
        <p>
          <strong className="font-medium text-ink-secondary">Orçamentos em aberto:</strong> todos os que ainda não
          viraram venda nem foram dados como perdidos, de qualquer data — o retorno de cada um fica na tela
          Orçamentos.
        </p>
        {storeShare !== null && (
          <p>
            <strong className="font-medium text-ink-secondary">% do faturamento:</strong> R$ vendido pelo WhatsApp ÷
            faturamento da loja no ERP no mesmo período. É uma aproximação: o valor marcado na conversa pode ser
            diferente da nota.
          </p>
        )}
      </div>
    </div>
  );
}

// "Quem mais vende pelo WhatsApp": a equipe toda, do maior R$ vendido pro
// menor. Clicar no nome filtra a tela pro vendedor.
function SellerRanking({
  sellers,
  teamTotal,
  selectedId,
  scope,
  hrefFor,
}: {
  sellers: SellerSales[];
  teamTotal: number;
  selectedId: string | null;
  scope: string;
  hrefFor: (id: string) => string;
}) {
  const max = Math.max(...sellers.map((s) => s.soldValue), 1);
  return (
    <Card className="p-0 overflow-hidden">
      <div className="px-5 pt-5 pb-4">
        <h3 className="text-sm font-semibold text-ink-primary">Quem mais vende pelo WhatsApp</h3>
        <p className="text-xs text-ink-muted mt-0.5">
          Ordenado pelo R$ vendido {scope} · clique no nome pra ver só as vendas da pessoa
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-ink-muted border-y border-border bg-surface-raised/40 whitespace-nowrap">
              <th className="font-medium py-3 px-5">Vendedor</th>
              <th className="font-medium py-3 px-4 min-w-[220px]">R$ vendido</th>
              <th className="font-medium py-3 px-4 text-right">Vendas</th>
              <th className="font-medium py-3 px-4 text-right">Ticket médio</th>
              <th className="font-medium py-3 px-4 text-right" title="Vendas ÷ atendimentos com resultado marcado">
                Conversão
              </th>
              <th className="font-medium py-3 px-4 text-right" title="Orçamentos do período que viraram venda">
                Orçamento → venda
              </th>
              <th className="font-medium py-3 px-4 text-right" title="Orçamentos dele ainda em aberto, de qualquer data">
                Em aberto agora
              </th>
            </tr>
          </thead>
          <tbody>
            {sellers.map((s, i) => {
              const withValue = s.sales - s.withoutValue;
              const selected = s.id !== null && s.id === selectedId;
              const leader = i === 0 && s.soldValue > 0;
              return (
                <tr
                  key={s.id ?? "sem-atendente"}
                  className={`border-b border-border/60 last:border-0 ${selected ? "bg-gold-400/5" : ""}`}
                >
                  <td className="py-3 px-5 whitespace-nowrap">
                    <span className="inline-flex w-6 text-ink-muted tabular-nums">
                      {leader ? <Trophy className="w-4 h-4 text-gold-400" aria-label="1º lugar" /> : `${i + 1}.`}
                    </span>
                    {s.id ? (
                      <Link
                        href={hrefFor(s.id)}
                        className={`font-medium hover:text-gold-400 hover:underline ${
                          selected ? "text-gold-400" : "text-ink-primary"
                        }`}
                      >
                        {s.name}
                      </Link>
                    ) : (
                      <span className="text-ink-secondary italic">{s.name}</span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-3">
                      <div className="flex-1 h-2 rounded-full bg-surface-raised overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gold-400"
                          style={{ width: `${s.soldValue ? Math.max((s.soldValue / max) * 100, 3) : 0}%` }}
                        />
                      </div>
                      <div className="w-28 text-right whitespace-nowrap">
                        <div className="text-ink-primary font-semibold tabular-nums">
                          {s.soldValue ? formatCurrency(s.soldValue) : "—"}
                        </div>
                        <div className="text-xs text-ink-muted tabular-nums">
                          {s.soldValue ? `${pct(s.soldValue, teamTotal)}% do total` : ""}
                          {s.withoutValue > 0 && (
                            <span className="block text-status-warning">+ {s.withoutValue} sem valor</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums text-ink-primary">{s.sales}</td>
                  <td className="py-3 px-4 text-right tabular-nums text-ink-secondary whitespace-nowrap">
                    {withValue ? formatCurrency(s.soldValue / withValue) : "—"}
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums text-ink-secondary whitespace-nowrap">
                    {s.marked ? (
                      <>
                        <span className="text-ink-primary font-medium">{pct(s.sales, s.marked)}%</span>{" "}
                        <span className="text-xs text-ink-muted">de {s.marked}</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums text-ink-secondary whitespace-nowrap">
                    {s.quotes ? (
                      <>
                        {s.quotesWon} de {s.quotes}{" "}
                        <span className="text-ink-primary font-medium">({pct(s.quotesWon, s.quotes)}%)</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums whitespace-nowrap">
                    {s.openQuotes ? (
                      <>
                        <span className="text-ink-primary">
                          {s.openQuotesValue ? formatCurrency(s.openQuotesValue) : "sem valor"}
                        </span>
                        <span className="block text-xs text-ink-muted">
                          {plural(s.openQuotes, "orçamento", "orçamentos")}
                        </span>
                      </>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {sellers.length === 0 && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-ink-muted">
                  Nenhuma venda nem orçamento marcado {scope}.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function ConversationLink({ id, name, number }: { id: string; name: string; number: number }) {
  return (
    <Link href={`/admin/whatsapp/suporte?c=${id}`} className="text-ink-primary hover:text-gold-400 hover:underline">
      {name} <span className="text-ink-muted">#{number}</span>
    </Link>
  );
}

// O dinheiro que ainda pode entrar: os orçamentos em aberto de maior valor.
function OpenQuotesCard({
  open,
  showAgent,
}: {
  open: { count: number; value: number; late: number; top: OpenQuoteRow[] };
  showAgent: boolean;
}) {
  return (
    <Card
      title="Orçamentos em aberto de maior valor"
      subtitle={
        open.count
          ? `${plural(open.count, "orçamento", "orçamentos")} esperando o cliente${
              open.value > 0 ? ` · ${formatCurrency(open.value)} no total` : ""
            }`
          : undefined
      }
    >
      {open.top.length === 0 ? (
        <p className="text-sm text-ink-muted">Nenhum orçamento em aberto agora.</p>
      ) : (
        <>
          <ul className="divide-y divide-border/60">
            {open.top.map((q) => (
              <li key={q.id} className="flex items-start justify-between gap-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <ConversationLink id={q.id} name={q.customerName} number={q.number} />
                  <div className="text-xs text-ink-muted mt-0.5">
                    {showAgent && q.agentName && <>{q.agentName} · </>}
                    {q.followUp ? (
                      <span className={q.late ? "text-status-critical" : undefined}>retorno {q.followUp}</span>
                    ) : (
                      "sem retorno marcado"
                    )}
                    {q.calls > 0 && <> · chamado {plural(q.calls, "vez", "vezes")}</>}
                  </div>
                </div>
                <span className="shrink-0 tabular-nums text-ink-primary font-medium">
                  {q.value !== null ? formatCurrency(q.value) : <span className="text-ink-muted font-normal">sem valor</span>}
                </span>
              </li>
            ))}
          </ul>
          {open.count > open.top.length && (
            <p className="mt-2 text-xs text-ink-muted">
              Mais {open.count - open.top.length} na tela{" "}
              <Link href="/admin/whatsapp/orcamentos?situacao=abertos" className="text-gold-400 hover:underline">
                Orçamentos
              </Link>
              .
            </p>
          )}
        </>
      )}
    </Card>
  );
}

function RecentSalesCard({ sales, showAgent, scope }: { sales: SaleRow[]; showAgent: boolean; scope: string }) {
  const row = (s: SaleRow) => (
    <li key={s.id} className="flex items-start justify-between gap-4 py-2.5 text-sm">
      <div className="min-w-0">
        <ConversationLink id={s.id} name={s.customerName} number={s.number} />
        <div className="text-xs text-ink-muted mt-0.5">
          {shortDateTime.format(s.at)}
          {showAgent && s.agentName && <> · {s.agentName}</>}
          {s.fromQuote && <span className="text-ink-secondary"> · era orçamento</span>}
        </div>
      </div>
      <span className="shrink-0 tabular-nums text-ink-primary font-medium">
        {s.value !== null ? formatCurrency(s.value) : <span className="text-status-warning font-normal">sem valor</span>}
      </span>
    </li>
  );
  return (
    <Card title="Vendas" subtitle={sales.length ? `${plural(sales.length, "venda", "vendas")} ${scope}, a mais nova primeiro` : undefined}>
      {sales.length === 0 ? (
        <p className="text-sm text-ink-muted">Nenhuma venda {scope}.</p>
      ) : (
        <>
          <ul className="divide-y divide-border/60">{sales.slice(0, SHOWN_SALES).map(row)}</ul>
          {sales.length > SHOWN_SALES && (
            <details className="group">
              <summary className="cursor-pointer pt-2 text-xs text-ink-secondary hover:text-ink-primary">
                Ver as outras {sales.length - SHOWN_SALES}
              </summary>
              <ul className="divide-y divide-border/60">{sales.slice(SHOWN_SALES).map(row)}</ul>
            </details>
          )}
        </>
      )}
    </Card>
  );
}
