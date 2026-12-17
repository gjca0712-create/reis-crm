"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition, type FormEvent } from "react";

// Período das Métricas de atendimento: um só pra tela inteira. Aparece no topo
// e de novo em "Resultado dos atendimentos" (a tela é comprida), mas é o mesmo
// filtro. Antes a seção tinha um filtro próprio e o "Período todo" dela seguia
// o do topo: com "Hoje" lá em cima, mostrava só hoje.
//
// As datas mostram sempre o período que está na tela. Só muda no "Aplicar":
// trocando sozinho ao digitar, "15" já ia embora no "1" (dia 01).

const chip = (active: boolean) =>
  `inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition-colors ${
    active
      ? "border-gold-400/40 bg-gold-400/15 text-gold-400"
      : "border-border bg-surface text-ink-secondary hover:text-ink-primary"
  }`;

export function MetricsPeriodFilter({
  periods,
  current,
  from,
  to,
  today,
}: {
  periods: { id: string; label: string }[];
  current: string; // o id do período, ou "datas"
  from: string; // AAAA-MM-DD
  to: string;
  today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const custom = current === "datas";

  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const [a, b] = [String(data.get("de")), String(data.get("ate"))].sort();
    startTransition(() => router.push(`?de=${a}&ate=${b}`, { scroll: false }));
  }

  const input = `h-8 rounded-full border bg-surface px-3 text-xs tabular-nums focus:outline-none focus:ring-2 focus:ring-gold-400/50 ${
    custom ? "border-gold-400/40 text-gold-400" : "border-border text-ink-secondary"
  }`;

  return (
    <div role="group" aria-label="Período" className="flex flex-wrap items-center gap-1.5">
      {periods.map((p) => (
        <Link
          key={p.id}
          href={`?periodo=${p.id}`}
          scroll={false}
          aria-current={p.id === current ? "page" : undefined}
          className={chip(p.id === current)}
        >
          {p.label}
        </Link>
      ))}
      {/* key: trocar pelos botões põe as datas do período novo nos campos. */}
      <form
        key={`${from}|${to}`}
        onSubmit={apply}
        className={`flex flex-wrap items-center gap-1.5 ${pending ? "opacity-60" : ""}`}
      >
        <input type="date" name="de" required min="2020-01-01" max={today} defaultValue={from} aria-label="De" className={input} />
        <span className="text-xs text-ink-muted">até</span>
        <input type="date" name="ate" required min="2020-01-01" max={today} defaultValue={to} aria-label="Até" className={input} />
        <button type="submit" disabled={pending} className={chip(false)}>
          Aplicar
        </button>
      </form>
    </div>
  );
}
