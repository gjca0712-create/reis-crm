"use client";

import { useEffect, useRef, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";

// As telas não se atualizavam sozinhas: a aba aberta o dia todo mostrava os
// números da hora em que foi aberta — na máquina do CEO "nada atualizava",
// enquanto quem abria a mesma tela na hora via tudo certo (10/12/2026). Busca
// os dados de novo de tempos em tempos com a aba visível e, voltando pra aba,
// na hora se já passou do tempo. Filtros da URL e o que está digitado
// continuam (router.refresh). Não empilha: só pede outra depois que a anterior
// chegou.
const CHECK_MS = 5_000;
// Tela pesada espera mais: no mínimo 10x o que a última atualização demorou.
const REST_FACTOR = 10;

export function PageAutoRefresh({ intervalMs = 30_000 }: { intervalMs?: number }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const refreshingRef = useRef(false);
  const lastRefresh = useRef(Date.now());
  const lastDuration = useRef(0);

  useEffect(() => {
    if (refreshingRef.current && !refreshing) lastDuration.current = Date.now() - lastRefresh.current;
    refreshingRef.current = refreshing;
  }, [refreshing]);

  useEffect(() => {
    let asking = false;
    let stopped = false;

    async function tick() {
      if (asking || refreshingRef.current || document.visibilityState !== "visible") return;
      const wait = Math.max(intervalMs, lastDuration.current * REST_FACTOR);
      if (Date.now() - lastRefresh.current < wait) return;
      asking = true;
      try {
        // Confere se o CRM está no ar antes: com o servidor reiniciando (deploy)
        // o router.refresh cai numa navegação comum, a aba vai pra página de
        // erro e fica lá até alguém dar F5. Login vencido (401) segue: vai pro
        // login, como deve.
        const res = await fetch("/api/whatsapp/versao", { cache: "no-store" });
        if (stopped || (!res.ok && res.status !== 401)) return;
        lastRefresh.current = Date.now();
        startRefresh(() => router.refresh());
      } catch {
        // servidor ou internet fora por um instante: tenta no próximo
      } finally {
        asking = false;
      }
    }

    const onWake = () => void tick();
    const id = window.setInterval(onWake, CHECK_MS);
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      stopped = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [router, intervalMs]);

  return null;
}

// Suporte e Chat interno têm a atualização deles, mais rápida; nos formulários
// (cadastro, edição, lançar venda) não há o que atualizar.
const OWN_REFRESH = ["/admin/whatsapp/suporte", "/admin/chat-interno"];
const FORM_PAGE = /\/(novo|editar)$|^\/admin\/atendentes\/[^/]+$/;

// Fica no layout do CRM e vale pra todas as outras telas. key: trocar de tela
// já traz dados novos, então a contagem recomeça.
export function AdminAutoRefresh() {
  const pathname = usePathname();
  if (OWN_REFRESH.includes(pathname) || FORM_PAGE.test(pathname)) return null;
  return <PageAutoRefresh key={pathname} />;
}
