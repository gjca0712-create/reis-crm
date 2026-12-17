import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { STORE_TIMEZONE, storeDayStart, type ErpPeriod } from "./period";
import { isFreshSyncRequest, noteErpViewed } from "./sync-request";

// Consultas das telas Produtos/Dashboard em cima do espelho do ERP (models
// Erp* em prisma/schema.prisma). Agregação no próprio Postgres (SQL), não em
// JS: com o histórico real do ERP são centenas de milhares de itens.
// Toda soma sai com ::float e toda contagem com ::int — senão o $queryRaw
// devolve Decimal/BigInt, que não serializam pra componentes client.
//
// "Venda válida" aqui é só `cancelada = false`: quem decide o que é venda de
// verdade no Órbita (autorizada, não orçamento/DAV) é o programa de
// sincronização, que só manda essas.

// Exportados (VALID_SALE, at, inRange, LOCAL_DATA) pra outras consultas do ERP
// seguirem as mesmas regras destas telas.
export const VALID_SALE = Prisma.sql`s.cancelada = false`;

// As colunas de data são `timestamp` SEM fuso, gravadas em UTC pelo Prisma. Já
// um Date passado no $queryRaw chega como `timestamptz` — e comparar os dois faz
// o Postgres converter a coluna pelo fuso DA SESSÃO (no banco local é
// America/Bahia): a janela inteira andaria 3h. Converter o parâmetro pra UTC sem
// fuso deixa a comparação igual em qualquer banco.
export function at(date: Date) {
  return Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;
}

export function inRange(start: Date, end: Date) {
  return Prisma.sql`s.data >= ${at(start)} AND s.data < ${at(end)}`;
}

// Converte o timestamp gravado (UTC, sem fuso) pro horário da loja antes de
// agrupar por dia/mês.
export const LOCAL_DATA = Prisma.sql`(s.data AT TIME ZONE 'UTC' AT TIME ZONE ${STORE_TIMEZONE})`;

// ---------------------------------------------------------------------------
// Estado dos dados: vazio (nunca sincronizou), demonstração, ou ERP de verdade.
// ---------------------------------------------------------------------------

export type ErpDataMode = "empty" | "demo" | "live";

// "live" assim que o ERP real começou a mandar QUALQUER coisa (a sincronização
// cria o ErpSyncState antes de gravar).
export async function getErpDataStatus(): Promise<{ mode: ErpDataMode; lastSyncAt: Date | null; syncRequested: boolean }> {
  noteErpViewed();
  const [state, demoSale, demoProduct, realSale, realProduct] = await Promise.all([
    prisma.erpSyncState.findUnique({ where: { id: "erp" } }),
    prisma.erpSale.findFirst({ where: { demo: true }, select: { id: true } }),
    prisma.erpProduct.findFirst({ where: { demo: true }, select: { id: true } }),
    prisma.erpSale.findFirst({ where: { demo: false }, select: { id: true } }),
    prisma.erpProduct.findFirst({ where: { demo: false }, select: { id: true } }),
  ]);
  const live = state || realSale || realProduct;
  const mode: ErpDataMode = live ? "live" : demoSale || demoProduct ? "demo" : "empty";
  return { mode, lastSyncAt: state?.lastSyncAt ?? null, syncRequested: isFreshSyncRequest(state?.requestedAt) };
}

// ---------------------------------------------------------------------------
// Vendas
// ---------------------------------------------------------------------------

export async function salesSummary(start: Date, end: Date) {
  const [row] = await prisma.$queryRaw<{ vendas: number; receita: number; desconto: number }[]>`
    SELECT COUNT(*)::int AS vendas,
           COALESCE(SUM(s.total), 0)::float AS receita,
           COALESCE(SUM(s.desconto), 0)::float AS desconto
    FROM "ErpSale" s
    WHERE ${VALID_SALE} AND ${inRange(start, end)}`;
  return {
    vendas: row.vendas,
    receita: row.receita,
    desconto: row.desconto,
    ticketMedio: row.vendas > 0 ? row.receita / row.vendas : 0,
  };
}

// Margem bruta só sobre itens COM custo — item sem custo cadastrado entraria
// como 100% de margem e inflaria o número. `coberturaCusto` diz quanto do
// faturamento de itens tem custo conhecido (pra tela avisar quando for baixo).
// Custo 0 conta como "sem custo" (a sincronização já grava null, isso é defesa).
// margemPct null = nenhum item do período tem custo (não dá pra calcular).
export async function marginSummary(start: Date, end: Date) {
  const [row] = await prisma.$queryRaw<{ receitaItens: number; receitaComCusto: number; custo: number }[]>`
    SELECT COALESCE(SUM(i."valorTotal"), 0)::float AS "receitaItens",
           COALESCE(SUM(CASE WHEN i."custoUnitario" > 0 THEN i."valorTotal" END), 0)::float AS "receitaComCusto",
           COALESCE(SUM(CASE WHEN i."custoUnitario" > 0 THEN i.quantidade * i."custoUnitario" END), 0)::float AS custo
    FROM "ErpSaleItem" i
    JOIN "ErpSale" s ON s.id = i."saleId"
    WHERE ${VALID_SALE} AND ${inRange(start, end)}`;
  const lucro = row.receitaComCusto - row.custo;
  return {
    lucroBruto: lucro,
    margemPct: row.receitaComCusto > 0 ? (lucro / row.receitaComCusto) * 100 : null,
    coberturaCusto: row.receitaItens > 0 ? (row.receitaComCusto / row.receitaItens) * 100 : 0,
  };
}

// Faturamento por dia ou por mês (horário da loja). Chave "YYYY-MM-DD"/"YYYY-MM".
export async function revenueSeries(period: ErpPeriod): Promise<Map<string, number>> {
  const format = period.granularity === "day" ? "YYYY-MM-DD" : "YYYY-MM";
  const rows = await prisma.$queryRaw<{ k: string; v: number }[]>`
    SELECT to_char(${LOCAL_DATA}, ${format}) AS k, SUM(s.total)::float AS v
    FROM "ErpSale" s
    WHERE ${VALID_SALE} AND ${inRange(period.start, period.end)}
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.k, r.v]));
}

export async function paymentMix(start: Date, end: Date) {
  return prisma.$queryRaw<{ forma: string; total: number; vendas: number }[]>`
    SELECT p.forma, SUM(p.valor)::float AS total, COUNT(DISTINCT p."saleId")::int AS vendas
    FROM "ErpSalePayment" p
    JOIN "ErpSale" s ON s.id = p."saleId"
    WHERE ${VALID_SALE} AND ${inRange(start, end)}
    GROUP BY p.forma
    ORDER BY total DESC`;
}

export async function salesBySeller(start: Date, end: Date) {
  return prisma.$queryRaw<{ vendedor: string; vendas: number; total: number }[]>`
    SELECT COALESCE(NULLIF(TRIM(s.vendedor), ''), 'Sem vendedor') AS vendedor,
           COUNT(*)::int AS vendas,
           SUM(s.total)::float AS total
    FROM "ErpSale" s
    WHERE ${VALID_SALE} AND ${inRange(start, end)}
    GROUP BY 1
    ORDER BY total DESC`;
}

// ---------------------------------------------------------------------------
// Produtos
// ---------------------------------------------------------------------------

export type ProductRanking = {
  codigo: number;
  descricao: string;
  grupo: string | null;
  unidade: string | null;
  quantidade: number;
  receita: number;
  lucro: number | null; // null = sem custo
  margemPct: number | null;
  estoque: number | null;
};

export type ProductOrder = "receita" | "quantidade" | "margem";

// De onde sai o "quanto vendeu" de cada produto:
// - "itens": itens das vendas (quantidade, valor e custo de verdade);
// - "estoque": enquanto o AlphaDashboard não manda os itens, a baixa do estoque
//   entre uma leitura do catálogo e outra (ErpStockMove). É estimativa: valor =
//   quantidade × preço de venda atual, e perda/ajuste de inventário também
//   aparece como saída. `desde` = começo do acompanhamento (null = ainda não
//   houve nenhuma leitura com estoque mexendo).
export type SalesSource = { fonte: "itens" | "estoque"; desde: Date | null };

export async function salesSource(): Promise<SalesSource> {
  const item = await prisma.erpSaleItem.findFirst({ select: { id: true } });
  if (item) return { fonte: "itens", desde: null };
  const first = await prisma.erpStockMove.findFirst({ orderBy: { data: "asc" }, select: { data: true } });
  return { fonte: "estoque", desde: first?.data ?? null };
}

// Saídas do estoque no período, por produto (fonte "estoque").
async function stockOutflow(start: Date, end: Date) {
  return prisma.$queryRaw<
    {
      codigo: number;
      descricao: string;
      grupo: string | null;
      unidade: string | null;
      estoque: number;
      quantidade: number;
      receita: number;
      lucro: number | null;
    }[]
  >`
    SELECT p.codigo, p.descricao, p.grupo, p.unidade, p.estoque::float AS estoque,
           SUM(-m.delta)::float AS quantidade,
           (SUM(-m.delta) * p."precoVarejo")::float AS receita,
           (CASE WHEN p.custo > 0 THEN SUM(-m.delta) * (p."precoVarejo" - p.custo) END)::float AS lucro
    FROM "ErpStockMove" m
    JOIN "ErpProduct" p ON p.codigo = m.codigo
    WHERE m.delta < 0 AND m.data >= ${at(start)} AND m.data < ${at(end)}
    GROUP BY p.codigo, p.descricao, p.grupo, p.unidade, p.estoque, p."precoVarejo", p.custo
    ORDER BY receita DESC`;
}

// Todos os produtos vendidos no período (ordenados por faturamento) — a tela
// usa pra ranking e curva ABC. Custo: soma só dos itens com custo conhecido.
export async function productSales(start: Date, end: Date, fonte: SalesSource["fonte"] = "itens"): Promise<ProductRanking[]> {
  if (fonte === "estoque") {
    return (await stockOutflow(start, end)).map((r) => ({
      ...r,
      margemPct: r.lucro != null && r.receita > 0 ? (r.lucro / r.receita) * 100 : null,
    }));
  }
  const rows = await prisma.$queryRaw<
    {
      codigo: number;
      descricao: string;
      grupo: string | null;
      unidade: string | null;
      estoque: number | null;
      quantidade: number;
      receita: number;
      receitaComCusto: number;
      custo: number | null;
    }[]
  >`
    SELECT i."produtoCodigo" AS codigo,
           COALESCE(MAX(p.descricao), MAX(i.descricao)) AS descricao,
           MAX(p.grupo) AS grupo,
           MAX(p.unidade) AS unidade,
           MAX(p.estoque)::float AS estoque,
           SUM(i.quantidade)::float AS quantidade,
           SUM(i."valorTotal")::float AS receita,
           COALESCE(SUM(CASE WHEN i."custoUnitario" > 0 THEN i."valorTotal" END), 0)::float AS "receitaComCusto",
           SUM(CASE WHEN i."custoUnitario" > 0 THEN i.quantidade * i."custoUnitario" END)::float AS custo
    FROM "ErpSaleItem" i
    JOIN "ErpSale" s ON s.id = i."saleId"
    LEFT JOIN "ErpProduct" p ON p.codigo = i."produtoCodigo"
    WHERE ${VALID_SALE} AND ${inRange(start, end)}
    GROUP BY i."produtoCodigo"
    ORDER BY receita DESC`;

  return rows.map((r) => {
    const lucro = r.custo != null && r.receitaComCusto > 0 ? r.receitaComCusto - r.custo : null;
    return {
      codigo: r.codigo,
      descricao: r.descricao,
      grupo: r.grupo,
      unidade: r.unidade,
      quantidade: r.quantidade,
      receita: r.receita,
      lucro,
      margemPct: lucro != null ? (lucro / r.receitaComCusto) * 100 : null,
      estoque: r.estoque,
    };
  });
}

export async function revenueByGroup(start: Date, end: Date, fonte: SalesSource["fonte"] = "itens") {
  if (fonte === "estoque") {
    return prisma.$queryRaw<{ grupo: string; receita: number }[]>`
      SELECT COALESCE(p.grupo, 'Sem grupo') AS grupo, SUM(-m.delta * p."precoVarejo")::float AS receita
      FROM "ErpStockMove" m
      JOIN "ErpProduct" p ON p.codigo = m.codigo
      WHERE m.delta < 0 AND m.data >= ${at(start)} AND m.data < ${at(end)}
      GROUP BY 1
      ORDER BY receita DESC`;
  }
  return prisma.$queryRaw<{ grupo: string; receita: number }[]>`
    SELECT COALESCE(p.grupo, 'Sem grupo') AS grupo, SUM(i."valorTotal")::float AS receita
    FROM "ErpSaleItem" i
    JOIN "ErpSale" s ON s.id = i."saleId"
    LEFT JOIN "ErpProduct" p ON p.codigo = i."produtoCodigo"
    WHERE ${VALID_SALE} AND ${inRange(start, end)}
    GROUP BY 1
    ORDER BY receita DESC`;
}

export async function stockOverview() {
  const [row] = await prisma.$queryRaw<
    { ativos: number; valorCusto: number; valorVenda: number; semCusto: number; negativos: number }[]
  >`
    SELECT COUNT(*)::int AS ativos,
           COALESCE(SUM(GREATEST(p.estoque, 0) * p.custo), 0)::float AS "valorCusto",
           COALESCE(SUM(GREATEST(p.estoque, 0) * p."precoVarejo"), 0)::float AS "valorVenda",
           COUNT(*) FILTER (WHERE p.custo IS NULL OR p.custo = 0)::int AS "semCusto",
           COUNT(*) FILTER (WHERE p.estoque < 0)::int AS negativos
    FROM "ErpProduct" p
    WHERE p.ativo = true`;
  return row;
}

// Ruptura: produto que VENDE (teve venda nos últimos 30 dias) e está sem estoque.
// Fonte "estoque": saiu do estoque nos últimos 30 dias e zerou.
type StockoutRow = { codigo: number; descricao: string; grupo: string | null; unidade: string; estoque: number; vendido30: number; receita30: number };

export async function stockouts(limit = 10, fonte: SalesSource["fonte"] = "itens") {
  const since = at(storeDayStart(29));
  if (fonte === "estoque") {
    return prisma.$queryRaw<StockoutRow[]>`
      SELECT p.codigo, p.descricao, p.grupo, p.unidade, p.estoque::float AS estoque,
             SUM(-m.delta)::float AS vendido30, (SUM(-m.delta) * p."precoVarejo")::float AS receita30
      FROM "ErpProduct" p
      JOIN "ErpStockMove" m ON m.codigo = p.codigo
      WHERE p.ativo = true AND p.estoque <= 0 AND m.delta < 0 AND m.data >= ${since}
      GROUP BY p.codigo, p.descricao, p.grupo, p.unidade, p.estoque, p."precoVarejo"
      ORDER BY receita30 DESC
      LIMIT ${limit}`;
  }
  return prisma.$queryRaw<StockoutRow[]>`
    SELECT p.codigo, p.descricao, p.grupo, p.unidade, p.estoque::float AS estoque,
           SUM(i.quantidade)::float AS vendido30, SUM(i."valorTotal")::float AS receita30
    FROM "ErpProduct" p
    JOIN "ErpSaleItem" i ON i."produtoCodigo" = p.codigo
    JOIN "ErpSale" s ON s.id = i."saleId"
    WHERE p.ativo = true AND p.estoque <= 0 AND ${VALID_SALE} AND s.data >= ${since}
    GROUP BY p.codigo, p.descricao, p.grupo, p.unidade, p.estoque
    ORDER BY receita30 DESC
    LIMIT ${limit}`;
}

const DEAD_STOCK_DAYS = 30;

type DeadStockRow = {
  codigo: number;
  descricao: string;
  grupo: string | null;
  unidade: string;
  estoque: number;
  valorParado: number | null;
  // modo "vendas": última venda do produto (null = nunca vendeu).
  // modo "estoque": última vez que o estoque mudou.
  desde: Date | null;
};

// Parados: tem estoque e está parado há 30+ dias. Ordenado pelo dinheiro parado
// (estoque × custo). Dois jeitos de saber, conforme o que o espelho tem:
// - modo "vendas": com os itens das vendas (30+ dias deles), parado = não saiu
//   em nenhuma venda nos últimos 30 dias (ou nunca vendeu).
// - modo "estoque": sem os itens (o AlphaDashboard ainda não manda), parado =
//   estoque não mexeu nos últimos 30 dias — nem vendeu nem chegou mercadoria.
// Nos dois, antes de ter 30 dias de acompanhamento `historicoDias` avisa a
// tela; senão, logo depois de ligar, o catálogo inteiro apareceria parado.
export async function deadStock(limit = 30) {
  const since = storeDayStart(DEAD_STOCK_DAYS - 1);
  const diasDesde = (d: Date | null | undefined) =>
    d ? Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000) : 0;

  const [itemHistory] = await prisma.$queryRaw<{ primeira: Date | null }[]>`
    SELECT MIN(s.data) AS primeira
    FROM "ErpSaleItem" i JOIN "ErpSale" s ON s.id = i."saleId"
    WHERE ${VALID_SALE}`;
  const modo: "vendas" | "estoque" = diasDesde(itemHistory?.primeira) >= DEAD_STOCK_DAYS ? "vendas" : "estoque";

  let historicoDias: number;
  let rows: DeadStockRow[];

  if (modo === "vendas") {
    historicoDias = diasDesde(itemHistory?.primeira);
    rows = await prisma.$queryRaw<DeadStockRow[]>`
      SELECT p.codigo, p.descricao, p.grupo, p.unidade, p.estoque::float AS estoque,
             (CASE WHEN p.custo > 0 THEN p.estoque * p.custo END)::float AS "valorParado",
             (SELECT MAX(s.data) FROM "ErpSaleItem" i JOIN "ErpSale" s ON s.id = i."saleId"
               WHERE i."produtoCodigo" = p.codigo AND ${VALID_SALE}) AS desde
      FROM "ErpProduct" p
      WHERE p.ativo = true AND p.estoque > 0
        AND (p."cadastradoEm" IS NULL OR p."cadastradoEm" < ${at(since)})
        AND NOT EXISTS (
          SELECT 1 FROM "ErpSaleItem" i JOIN "ErpSale" s ON s.id = i."saleId"
          WHERE i."produtoCodigo" = p.codigo AND ${VALID_SALE} AND s.data >= ${at(since)}
        )
      ORDER BY "valorParado" DESC NULLS LAST`;
  } else {
    // Começo do acompanhamento = produto mais antigo sem mexer (a primeira
    // importação, na prática).
    const [watch] = await prisma.$queryRaw<{ inicio: Date | null }[]>`
      SELECT MIN(COALESCE(p."estoqueAlteradoEm", p."updatedAt")) AS inicio
      FROM "ErpProduct" p
      WHERE p.demo = false`;
    historicoDias = diasDesde(watch?.inicio);
    rows =
      historicoDias < DEAD_STOCK_DAYS
        ? []
        : await prisma.$queryRaw<DeadStockRow[]>`
            SELECT p.codigo, p.descricao, p.grupo, p.unidade, p.estoque::float AS estoque,
                   (CASE WHEN p.custo > 0 THEN p.estoque * p.custo END)::float AS "valorParado",
                   COALESCE(p."estoqueAlteradoEm", p."updatedAt") AS desde
            FROM "ErpProduct" p
            WHERE p.ativo = true AND p.demo = false AND p.estoque > 0
              AND COALESCE(p."estoqueAlteradoEm", p."updatedAt") < ${at(since)}
            ORDER BY "valorParado" DESC NULLS LAST`;
  }

  return {
    modo,
    historicoDias,
    historicoSuficiente: historicoDias >= DEAD_STOCK_DAYS,
    dias: DEAD_STOCK_DAYS,
    total: rows.length,
    valorTotal: rows.reduce((sum, r) => sum + (r.valorParado ?? 0), 0),
    itens: rows.slice(0, limit),
  };
}
