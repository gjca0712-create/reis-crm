"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { MessageCircle, Pencil, RotateCcw } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { FOLLOW_UP_OPTIONS, QUOTE_LOST_REASONS, moneyInput } from "@/lib/whatsapp/outcome";
import {
  closeQuote,
  reopenQuote,
  setQuoteValue,
  snoozeQuote,
} from "@/app/admin/(app)/whatsapp/suporte/actions";

// Os botões de um orçamento, usados na aba Retornos do Suporte (visual do
// WhatsApp) e na tela Orçamentos (visual do CRM).
const LOOKS = {
  wa: {
    pill: "rounded-full border border-wa-border bg-wa-panel px-2 py-1 text-xs text-wa-muted hover:text-wa-text disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-wa-green",
    button:
      "rounded-full border border-wa-border px-2.5 py-1 text-xs font-medium text-wa-text hover:bg-wa-active disabled:opacity-50",
    primary:
      "inline-flex items-center gap-1 rounded-full bg-wa-green px-2.5 py-1 text-xs font-medium text-wa-bg hover:brightness-110 disabled:opacity-60",
    field: "border-wa-border bg-wa-bg focus-within:ring-wa-green",
    prefix: "text-wa-muted",
    input: "text-wa-text placeholder:text-wa-muted/60",
  },
  crm: {
    pill: "rounded-full border border-border bg-page px-2.5 py-1.5 text-xs text-ink-secondary hover:text-ink-primary disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-gold-400/50",
    button:
      "inline-flex items-center gap-1 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-raised disabled:opacity-50",
    primary:
      "inline-flex items-center gap-1 rounded-full bg-gold-400 px-3 py-1.5 text-xs font-medium text-page hover:bg-gold-300 disabled:opacity-60",
    field: "border-border bg-page focus-within:ring-gold-400/50",
    prefix: "text-ink-muted",
    input: "text-ink-primary placeholder:text-ink-muted",
  },
} as const;
type Look = keyof typeof LOOKS;

function useQuoteTask() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(task: () => Promise<{ error?: string }>, done?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await task();
      if (result.error) setError(result.error);
      else done?.();
    });
  }
  return { pending, error, setError, run };
}

function MoneyForm({
  look,
  initial,
  placeholder,
  submit,
  pending,
  onSubmit,
  onCancel,
}: {
  look: Look;
  initial: number | null;
  placeholder: string;
  submit: string;
  pending: boolean;
  onSubmit: (raw: string) => void;
  onCancel: () => void;
}) {
  const style = LOOKS[look];
  const [money, setMoney] = useState(moneyInput(initial));
  return (
    <form
      className="flex flex-wrap items-center gap-1.5 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(money);
      }}
    >
      <span className={`inline-flex items-center rounded-full border pl-2.5 focus-within:ring-1 ${style.field}`}>
        <span className={style.prefix}>R$</span>
        <input
          autoFocus
          inputMode="decimal"
          value={money}
          onChange={(e) => setMoney(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onCancel();
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className={`w-28 bg-transparent px-1.5 py-1 tabular-nums focus:outline-none ${style.input}`}
        />
      </span>
      <button type="submit" disabled={pending} className={style.primary}>
        {submit}
      </button>
    </form>
  );
}

// Orçamento em aberto: "Chamar" abre a Nova conversa com a mensagem de retorno
// pronta; "Vendeu", "Não fechou" e "Adiar" resolvem ali mesmo.
export function QuoteActions({
  id,
  customerId,
  value,
  look,
}: {
  id: string;
  customerId: string;
  value: number | null;
  look: Look;
}) {
  const { pending, error, setError, run } = useQuoteTask();
  // "Vendeu": falta o valor da venda antes de fechar (já vem o do orçamento).
  const [askingSale, setAskingSale] = useState(false);
  const style = LOOKS[look];

  return (
    <div className={`space-y-1.5 ${pending ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Link href={`/admin/whatsapp/suporte?novo=${customerId}&retorno=${id}`} className={style.primary}>
          <MessageCircle className="w-3.5 h-3.5" /> Chamar
        </Link>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            setError(null);
            setAskingSale((v) => !v);
          }}
          aria-expanded={askingSale}
          className={style.button}
          title="O cliente comprou (pelo WhatsApp, na loja ou por telefone)"
        >
          Vendeu
        </button>
        <select
          className={style.pill}
          value=""
          disabled={pending}
          onChange={(e) => run(() => closeQuote(id, "PERDIDO", e.target.value))}
          aria-label="Marcar que o orçamento não fechou"
        >
          <option value="" disabled>
            Não fechou…
          </option>
          {QUOTE_LOST_REASONS.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
        <select
          className={style.pill}
          value=""
          disabled={pending}
          onChange={(e) => run(() => snoozeQuote(id, Number(e.target.value)))}
          aria-label="Adiar o retorno"
        >
          <option value="" disabled>
            Adiar…
          </option>
          {FOLLOW_UP_OPTIONS.map((o) => (
            <option key={o.days} value={o.days}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {askingSale && (
        <MoneyForm
          look={look}
          initial={value}
          placeholder="valor da venda"
          submit="Confirmar venda"
          pending={pending}
          onCancel={() => setAskingSale(false)}
          onSubmit={(raw) => {
            if (!raw.trim()) setError("Coloque o valor da venda.");
            else run(() => closeQuote(id, "VENDIDO", undefined, raw));
          }}
        />
      )}
      {error && <p className="text-xs text-status-critical">{error}</p>}
    </div>
  );
}

// O valor do orçamento em aberto: clicar muda (ou põe, se marcaram sem valor).
export function QuoteValue({ id, value }: { id: string; value: number | null }) {
  const { pending, error, run } = useQuoteTask();
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <div className="space-y-1">
        <MoneyForm
          look="crm"
          initial={value}
          placeholder="valor do orçamento"
          submit="Salvar"
          pending={pending}
          onCancel={() => setEditing(false)}
          onSubmit={(raw) => run(() => setQuoteValue(id, raw), () => setEditing(false))}
        />
        {error && <p className="text-xs text-status-critical">{error}</p>}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title="Mudar o valor do orçamento"
      className="group inline-flex items-center gap-1.5 tabular-nums hover:text-gold-400"
    >
      {value !== null ? (
        <span className="font-semibold">{formatCurrency(value)}</span>
      ) : (
        <span className="text-sm text-gold-400 underline underline-offset-2">Colocar valor</span>
      )}
      <Pencil className="w-3 h-3 text-ink-muted group-hover:text-gold-400" aria-hidden="true" />
    </button>
  );
}

// "Não fechou" marcado errado, ou o cliente voltou.
export function ReopenQuote({ id }: { id: string }) {
  const { pending, error, run } = useQuoteTask();
  return (
    <div className="space-y-1">
      <button type="button" disabled={pending} onClick={() => run(() => reopenQuote(id))} className={LOOKS.crm.button}>
        <RotateCcw className="w-3.5 h-3.5" /> Reabrir
      </button>
      {error && <p className="text-xs text-status-critical">{error}</p>}
    </div>
  );
}
