"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";

// Telas de acompanhamento (Dashboard, Métricas de atendimento, Vendas pelo
// WhatsApp) não se atualizavam sozinhas: a aba aberta o dia todo mostrava os
// números da hora em que foi aberta — na máquina do CEO "nada atualizava",
// enquanto quem abria a mesma tela na hora via tudo certo (10/12/2026). Busca
// os dados de novo a cada minuto com a aba visível e, voltando pra aba, na
// hora se já passou do tempo. Filtros da URL continuam (router.refresh). Não
// empilha: só pede outra depois que a anterior chegou.
const CHECK_MS = 5_000;

export function PageAutoRefresh({ intervalMs = 60_000 }: { intervalMs?: number }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const refreshingRef = useRef(false);
  const lastRefresh = useRef(Date.now());

  useEffect(() => {
    refreshingRef.current = refreshing;
  }, [refreshing]);

  useEffect(() => {
    function tick() {
      if (document.visibilityState !== "visible" || refreshingRef.current) return;
      if (Date.now() - lastRefresh.current < intervalMs) return;
      lastRefresh.current = Date.now();
      startRefresh(() => router.refresh());
    }
    const id = window.setInterval(tick, CHECK_MS);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, [router, intervalMs]);

  return null;
}
