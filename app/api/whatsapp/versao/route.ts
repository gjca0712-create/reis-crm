import { NextResponse } from "next/server";
import { getTokenSession } from "@/lib/session";
import { resultsVersion, supportVersion } from "@/lib/whatsapp/live";

export const dynamic = "force-dynamic";

// "Mudou alguma coisa no Suporte?" (v) e "mudou algum resultado?" (r) — a tela
// pergunta a cada 2 ou 3 s (LiveRefresh, PageAutoRefresh) e só recarrega quando
// muda. Só confere o login (sem ir no banco): é chamada
// o tempo todo e devolve só contadores, nenhum dado de cliente.
export async function GET() {
  if (!(await getTokenSession())) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  return NextResponse.json({ v: supportVersion(), r: resultsVersion() }, { headers: { "Cache-Control": "no-store" } });
}
