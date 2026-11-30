"use client";

import { useFormStatus } from "react-dom";

// Enquanto o servidor confere a senha, o botão mostra que está entrando — sem
// isso, numa conexão lenta parecia que o clique não tinha feito nada e a pessoa
// clicava de novo (e cada clique com senha errada conta pra trava de 5 tentativas).
export function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-lg bg-gold-400 text-page font-semibold py-2.5 hover:bg-gold-300 transition-colors disabled:opacity-70 disabled:cursor-wait"
    >
      {pending ? "Entrando…" : "Entrar"}
    </button>
  );
}
