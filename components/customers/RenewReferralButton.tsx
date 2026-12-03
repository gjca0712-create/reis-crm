"use client";

import { useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { renewReferralAction } from "@/app/admin/(app)/clientes/actions";
import { REFERRAL_DAYS } from "@/lib/referral";

// "Renovar indicação": o indicador avisou que continua indicando esse cliente.
// Pede confirmação antes (dá mais 30 dias de cashback pra ele).
export function RenewReferralButton({
  customerId,
  partnerName,
  compact = false,
}: {
  customerId: string;
  partnerName: string;
  compact?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  if (confirming) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2 text-xs">
        <span className="text-ink-secondary">
          {partnerName} avisou que continua indicando? Vale mais {REFERRAL_DAYS} dias a partir de hoje.
        </span>
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              await renewReferralAction(customerId);
              setConfirming(false);
            })
          }
          className="rounded-md bg-gold-400 text-page px-2.5 py-1 font-semibold hover:bg-gold-300 disabled:opacity-50"
        >
          {pending ? "Renovando..." : "Sim, renovar"}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className="text-ink-muted hover:text-ink-primary"
        >
          Cancelar
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setConfirming(true)}
      className={`inline-flex items-center gap-1.5 rounded-md border border-border-strong text-ink-primary hover:bg-surface-raised transition-colors ${
        compact ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-xs font-medium"
      }`}
    >
      <RefreshCw className="w-3.5 h-3.5" /> Renovar indicação
    </button>
  );
}
