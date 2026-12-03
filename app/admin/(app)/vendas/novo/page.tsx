import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { Card } from "@/components/ui/Card";
import { SaleForm } from "@/components/sales/SaleForm";
import { requireFeature } from "@/lib/session";
import { createSale } from "../actions";

export default async function NovaVendaPage() {
  await requireFeature("vendas");

  const [customerRows, partners] = await Promise.all([
    prisma.customer.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, bairro: true, referredById: true, referredAt: true, createdAt: true },
    }),
    prisma.partner.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, profissao: true } }),
  ]);
  // Datas como texto pro formulário (componente de navegador) calcular se a
  // indicação ainda vale na data escolhida.
  const customers = customerRows.map((c) => ({
    ...c,
    referredAt: c.referredAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
  }));

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-ink-primary">Registrar venda</h1>
        <p className="text-sm text-ink-muted mt-0.5">
          Pontos de fidelidade e cashback são calculados automaticamente. A indicação vale 30 dias; depois só conta
          se o indicador avisar que continua indicando o cliente.
        </p>
      </div>
      {customers.length === 0 ? (
        <Card>
          <p className="text-sm text-ink-muted">
            Cadastre um cliente antes de registrar uma venda.{" "}
            <Link href="/admin/clientes/novo" className="text-gold-400 hover:text-gold-300">
              Cadastrar cliente
            </Link>
          </p>
        </Card>
      ) : (
        <SaleForm action={createSale} customers={customers} partners={partners} />
      )}
    </div>
  );
}
