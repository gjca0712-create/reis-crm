"use client";

import { useActionState, useRef } from "react";
import { Trash2 } from "lucide-react";
import { deleteUser } from "./actions";

// Botão "Excluir" da lista de Atendentes, com confirmação (não tem desfazer).
export function ExcluirUsuario({ id, name, openConversations }: { id: string; name: string; openConversations: number }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, formAction, pending] = useActionState(deleteUser, undefined);

  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        className="inline-flex items-center gap-1.5 text-ink-muted hover:text-status-critical transition-colors"
        aria-label={`Excluir ${name}`}
      >
        <Trash2 className="w-4 h-4" /> Excluir
      </button>

      <dialog
        ref={dialog}
        aria-labelledby={`excluir-${id}`}
        className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface p-0 text-ink-primary backdrop:bg-black/70"
      >
        <form action={formAction} className="flex flex-col gap-4 p-5">
          <input type="hidden" name="userId" value={id} />
          <h2 id={`excluir-${id}`} className="text-base font-semibold">
            Excluir {name}?
          </h2>
          <ul className="list-disc pl-5 space-y-1.5 text-sm text-ink-secondary">
            <li>Perde o acesso ao CRM na hora, mesmo se estiver com ele aberto.</li>
            {openConversations > 0 && (
              <li>
                {openConversations === 1
                  ? "A conversa em aberto com esse usuário volta pra fila de espera."
                  : `As ${openConversations} conversas em aberto com esse usuário voltam pra fila de espera.`}
              </li>
            )}
            <li>O nome continua nas vendas, mensagens e métricas antigas.</li>
            <li>Não dá pra desfazer. Se a pessoa voltar, cadastre de novo (pode ser o mesmo e-mail).</li>
          </ul>
          {state?.error && (
            <p className="rounded-lg border border-status-critical/30 bg-status-critical/10 px-3 py-2 text-sm text-status-critical">
              {state.error}
            </p>
          )}
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => dialog.current?.close()}
              className="rounded-lg border border-border-strong text-ink-secondary px-4 py-2 text-sm hover:text-ink-primary transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={pending}
              className="rounded-lg bg-status-critical text-white font-semibold px-4 py-2 text-sm hover:opacity-90 transition-opacity disabled:opacity-60"
            >
              {pending ? "Excluindo…" : "Excluir usuário"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
