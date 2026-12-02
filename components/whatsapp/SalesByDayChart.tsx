"use client";

import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { CHART_INK } from "@/lib/chart-colors";
import { formatCurrency } from "@/lib/format";

// R$ vendido pelo WhatsApp em cada dia do período (whatsapp/vendas). Uma série
// só, no dourado da marca; a quantidade de vendas do dia vai na dica.

type Point = { day: string; value: number; count: number };

const GOLD = "#D4AF37";

// "2026-11-16" → "16/11", sem passar por new Date() (que leria em UTC).
function dayLabel(key: string) {
  const [, m, d] = key.split("-");
  return `${d}/${m}`;
}

function axisMoney(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
  if (value >= 1000) return `${(value / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return String(value);
}

function DayTip({ active, payload }: { active?: boolean; payload?: { payload: Point }[] }) {
  const p = active ? payload?.[0]?.payload : undefined;
  if (!p) return null;
  return (
    <div className="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs shadow-lg">
      <div className="text-ink-secondary mb-0.5">{dayLabel(p.day)}</div>
      <div className="text-ink-primary font-medium tabular-nums">{formatCurrency(p.value)}</div>
      <div className="text-ink-muted">
        {p.count} venda{p.count === 1 ? "" : "s"}
      </div>
    </div>
  );
}

export function SalesByDayChart({ data }: { data: Point[] }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
        <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
        <XAxis
          dataKey="day"
          tickFormatter={dayLabel}
          tick={{ fill: CHART_INK.muted, fontSize: 11 }}
          axisLine={{ stroke: CHART_INK.baseline }}
          tickLine={false}
          minTickGap={16}
        />
        <YAxis
          tick={{ fill: CHART_INK.muted, fontSize: 11 }}
          axisLine={false}
          tickLine={false}
          width={48}
          tickFormatter={axisMoney}
        />
        <Tooltip content={<DayTip />} cursor={{ fill: "rgba(247,243,234,0.05)" }} />
        <Bar dataKey="value" name="Vendido" fill={GOLD} radius={[4, 4, 0, 0]} maxBarSize={28} />
      </BarChart>
    </ResponsiveContainer>
  );
}
