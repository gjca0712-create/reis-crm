"use client";

import { useState } from "react";
import { ROLE_LABELS, type Role } from "@/lib/constants";
import { SECTORS } from "@/lib/whatsapp/sectors";
import { customizableFeaturesFor, defaultFeaturesFor, FEATURE_LABELS, type Feature } from "@/lib/permissions";
import { createAgent } from "./actions";

const inputClass =
  "w-full rounded-lg bg-page border border-border px-3 py-2.5 text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-gold-400/50";

// Telas já escolhidas no cadastro: o usuário entra e vê na hora o que foi
// marcado aqui. Trocar o perfil volta a marcação pro padrão desse perfil.
export function NovoUsuarioForm() {
  const [role, setRole] = useState<Role>("ATENDENTE");
  const [marked, setMarked] = useState<Feature[]>(() => defaultFeaturesFor("ATENDENTE"));
  const isCeo = role === "CEO";
  const options = customizableFeaturesFor(role);
  const semTela = !isCeo && marked.length === 0;

  function changeRole(next: Role) {
    setRole(next);
    const allowed = customizableFeaturesFor(next);
    setMarked(defaultFeaturesFor(next).filter((f) => allowed.includes(f)));
  }

  function toggle(feature: Feature, on: boolean) {
    setMarked((prev) => (on ? [...prev, feature] : prev.filter((f) => f !== feature)));
  }

  return (
    <form action={createAgent} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label className="block">
        <span className="block text-sm text-ink-secondary mb-1.5">Nome completo *</span>
        <input name="name" required className={inputClass} placeholder="Nome do atendente" />
      </label>
      <label className="block">
        <span className="block text-sm text-ink-secondary mb-1.5">E-mail *</span>
        <input name="email" type="email" required className={inputClass} placeholder="atendente@reismateriais.com.br" />
      </label>
      <label className="block">
        <span className="block text-sm text-ink-secondary mb-1.5">Senha *</span>
        <input name="password" type="password" required minLength={6} className={inputClass} placeholder="Mínimo 6 caracteres" />
      </label>
      <label className="block">
        <span className="block text-sm text-ink-secondary mb-1.5">Perfil</span>
        <select name="role" value={role} onChange={(e) => changeRole(e.target.value as Role)} className={inputClass}>
          <option value="ATENDENTE">Atendente</option>
          <option value="VENDEDOR">Vendedor</option>
          <option value="GERENTE">Gerente</option>
          <option value="CEO">CEO</option>
        </select>
      </label>
      <label className="block">
        <span className="block text-sm text-ink-secondary mb-1.5">Setor (WhatsApp Suporte)</span>
        <select name="sector" defaultValue={""} className={inputClass}>
          <option value="">Sem setor (só a entrada geral)</option>
          {SECTORS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="sm:col-span-2 border-t border-border pt-4">
        <legend className="text-sm text-ink-secondary mb-1">Telas que ele vai ver ao entrar</legend>
        {isCeo ? (
          <p className="text-sm text-ink-muted mt-2">CEO vê todas as telas.</p>
        ) : (
          <>
            <p className="text-xs text-ink-muted mb-3">
              Já vem marcado o padrão do perfil {ROLE_LABELS[role] ?? role}. Desmarque ou marque o que quiser.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
              {options.map((feature) => (
                <label key={feature} className="flex items-center gap-2.5 text-sm text-ink-secondary">
                  <input
                    type="checkbox"
                    name={feature}
                    checked={marked.includes(feature)}
                    onChange={(e) => toggle(feature, e.target.checked)}
                    className="w-4 h-4 rounded border-border-strong accent-gold-400"
                  />
                  <span>{FEATURE_LABELS[feature]}</span>
                </label>
              ))}
            </div>
          </>
        )}
      </fieldset>

      <div className="sm:col-span-2 flex items-center justify-end gap-3">
        {semTela && <span className="text-xs text-status-warning">Marque pelo menos uma tela.</span>}
        <button
          type="submit"
          disabled={semTela}
          className="rounded-lg bg-gold-400 text-page font-semibold px-5 py-2.5 text-sm hover:bg-gold-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Criar usuário
        </button>
      </div>
    </form>
  );
}
