"use client";

import Link from "next/link";
import { formatCurrency } from "@/lib/format";
import { followUpLabel } from "@/lib/whatsapp/outcome";
import { ContactAvatar } from "./ContactAvatar";
import { QuoteActions } from "./QuoteActions";

// Um orçamento em aberto na aba Retornos (datas em ISO: vem do servidor).
export type FollowUpItem = {
  id: string; // a conversa do orçamento
  number: number;
  customerId: string;
  customerName: string;
  value: number | null;
  quotedAt: string;
  followUpAt: string;
  calls: number;
  agentName: string | null; // na visão Equipe: de quem é
  canOpen: boolean; // dá pra abrir a conversa (em aberto, ou CEO/Gerente)
};

const quotedDay = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Bahia", day: "2-digit", month: "2-digit" });

// Aba "Retornos" do Suporte: os orçamentos em aberto cujo retorno chegou (os
// próximos ficam embaixo, recolhidos). "Chamar" abre a Nova conversa com o
// cliente e a mensagem de retorno prontas; "Vendeu", "Não fechou" e "Adiar"
// resolvem ali mesmo.
export function QuoteFollowUps({
  due,
  upcoming,
  activeId,
}: {
  due: FollowUpItem[];
  upcoming: FollowUpItem[];
  activeId: string | undefined;
}) {
  return (
    <div className="overflow-y-auto flex-1 min-h-0 rounded-b-2xl">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-wa-border bg-wa-panel px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-wa-green">
        <span>Retornar hoje</span>
        <span className="min-w-[20px] text-center leading-[18px] text-wa-muted">{due.length}</span>
      </div>
      {due.length > 0 ? (
        due.map((q) => <FollowUpRow key={q.id} item={q} active={q.id === activeId} />)
      ) : (
        <p className="px-4 py-4 text-xs text-wa-muted">
          Nenhum retorno pra hoje. Quando uma conversa é marcada como Orçamento, o cliente aparece aqui no dia de
          chamar de novo.
        </p>
      )}
      <Link
        href="/admin/whatsapp/orcamentos"
        className="block border-b border-wa-border px-4 py-2.5 text-xs font-medium text-wa-green hover:bg-wa-active"
      >
        Ver todos os orçamentos
      </Link>
      {upcoming.length > 0 && (
        <details className="group">
          <summary className="sticky top-0 z-10 flex cursor-pointer list-none items-center justify-between gap-2 border-y border-wa-border bg-wa-panel px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-wa-muted hover:text-wa-text">
            <span>Próximos retornos</span>
            <span className="min-w-[20px] text-center leading-[18px]">{upcoming.length}</span>
          </summary>
          {upcoming.map((q) => (
            <FollowUpRow key={q.id} item={q} active={q.id === activeId} />
          ))}
        </details>
      )}
    </div>
  );
}

function FollowUpRow({ item, active }: { item: FollowUpItem; active: boolean }) {
  const when = followUpLabel(new Date(item.followUpAt));

  const name = (
    <span className="text-[15px] text-wa-text truncate">
      {item.customerName} <span className="text-[13px] font-semibold">#{item.number}</span>
    </span>
  );

  return (
    <div
      className={`relative flex gap-3 px-3 py-3 border-b border-wa-border ${active ? "bg-wa-active" : ""}`}
    >
      {when.late && (
        <span className="absolute left-0 top-0 bottom-0 w-1 bg-[rgb(244,63,94)]" title="Retorno atrasado" />
      )}
      <ContactAvatar customerId={item.customerId} name={item.customerName} className="w-10 h-10 text-sm shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          {item.canOpen ? (
            <Link href={`/admin/whatsapp/suporte?c=${item.id}`} className="min-w-0 truncate hover:underline">
              {name}
            </Link>
          ) : (
            name
          )}
          <span className="shrink-0 text-[13px] font-semibold text-wa-text tabular-nums">
            {item.value !== null ? formatCurrency(item.value) : <span className="font-normal text-wa-muted">sem valor</span>}
          </span>
        </div>
        <p className="text-[12px] text-wa-muted truncate">
          Orçamento de {quotedDay.format(new Date(item.quotedAt))}
          {item.calls > 0 ? ` · já chamado ${item.calls}×` : ""}
          {item.agentName ? ` · ${item.agentName}` : ""}
        </p>
        <p className={`text-[12px] ${when.late ? "text-[rgb(244,63,94)]" : "text-wa-muted"}`}>
          Retorno: <span className={when.late ? "" : "text-wa-text"}>{when.text}</span>
        </p>
        <div className="pt-1">
          <QuoteActions id={item.id} customerId={item.customerId} value={item.value} look="wa" />
        </div>
      </div>
    </div>
  );
}
