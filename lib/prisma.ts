import { PrismaClient } from "@prisma/client";
import { recordSlowQuery } from "./perf-monitor";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// Cada consulta passa pelo recordSlowQuery: as lentas aparecem no log do
// Railway como "[lento]" (lib/perf-monitor.ts).
function createPrisma(): PrismaClient {
  const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  client.$on("query", (e) => recordSlowQuery(e.query, e.duration));
  return client as unknown as PrismaClient;
}

export const prisma = globalForPrisma.prisma ?? createPrisma();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
