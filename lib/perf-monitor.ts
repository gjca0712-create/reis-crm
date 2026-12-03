// Diagnóstico de lentidão no log do Railway — busque por "[lento]". A cada
// minuto, só se teve problema:
// - consultas ao banco que passaram de SLOW_QUERY_MS (agrupadas por tabela e
//   filtro, com quantas vezes e a mais demorada);
// - o servidor travado (o Node ficou ocupado e não atendeu ninguém nesse
//   tempo — CPU no limite, WhatsApp processando muita coisa de uma vez...).
// O SQL do Prisma vem com $1, $2 no lugar dos valores: não vai telefone nem
// texto de mensagem pro log.
//
// recordSlowQuery é chamado pelo lib/prisma.ts; startPerfMonitor pelo
// instrumentation.ts (só no Node).

const SLOW_QUERY_MS = 500;
const LOOP_SLOW_MS = 200;
const REPORT_MS = 60_000;
const TOP_QUERIES = 6;

type Stat = { count: number; max: number; total: number };

const g = globalThis as unknown as { __slowQueries?: Map<string, Stat>; __perfMonitor?: boolean };
const slowQueries = () => (g.__slowQueries ??= new Map());

// 'SELECT "public"."Message"."id", ... FROM "public"."Message" WHERE ("public"."Message"."conversationId" = $1) ORDER BY ...'
// → 'SELECT Message WHERE (Message.conversationId = $1)'
function describe(sql: string): string {
  const text = sql.replace(/\s+/g, " ").replace(/"public"\./g, "").replace(/"/g, "");
  const verb = text.split(" ", 1)[0]?.toUpperCase() ?? "";
  const table =
    text.match(/\bFROM (\w+)/)?.[1] ?? text.match(/\bUPDATE (\w+)/)?.[1] ?? text.match(/\bINTO (\w+)/)?.[1] ?? "?";
  const where = text.match(/\bWHERE (.*?)(?: ORDER BY| LIMIT| OFFSET| GROUP BY| RETURNING|$)/)?.[1];
  return `${verb} ${table}${where ? ` WHERE ${where.slice(0, 140)}` : ""}`;
}

export function recordSlowQuery(sql: string, ms: number): void {
  if (ms < SLOW_QUERY_MS) return;
  const key = describe(sql);
  const stat = slowQueries().get(key) ?? { count: 0, max: 0, total: 0 };
  stat.count++;
  stat.max = Math.max(stat.max, ms);
  stat.total += ms;
  slowQueries().set(key, stat);
}

export async function startPerfMonitor(): Promise<void> {
  if (g.__perfMonitor) return;
  g.__perfMonitor = true;
  const { monitorEventLoopDelay } = await import("node:perf_hooks");
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  console.log(`[lento] monitor ligado: avisa consulta acima de ${SLOW_QUERY_MS} ms e servidor travado.`);

  setInterval(() => {
    const p99 = Math.round(loop.percentile(99) / 1e6);
    const peak = Math.round(loop.max / 1e6);
    loop.reset();
    const queries = [...slowQueries().entries()].sort((a, b) => b[1].total - a[1].total);
    slowQueries().clear();
    const memory = `memória ${Math.round(process.memoryUsage().rss / 1_048_576)} MB`;

    if (p99 >= LOOP_SLOW_MS) {
      console.warn(`[lento] servidor travado no último minuto: p99 ${p99} ms, pico ${peak} ms · ${memory}`);
    }
    if (queries.length) {
      const count = queries.reduce((n, [, s]) => n + s.count, 0);
      console.warn(`[lento] ${count} consulta(s) ao banco acima de ${SLOW_QUERY_MS} ms no último minuto · ${memory}`);
      for (const [query, s] of queries.slice(0, TOP_QUERIES)) {
        console.warn(`[lento]   ${s.count}x, até ${Math.round(s.max)} ms: ${query}`);
      }
    }
  }, REPORT_MS).unref();
}
