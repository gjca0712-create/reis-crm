// Roda uma vez quando o processo do Next sobe (todo deploy novo ou restart do
// container no Railway). Sem isso, uma linha de WhatsApp já pareada antes só
// reconectava quando alguém abria a tela de WhatsApp Suporte manualmente — e
// mensagens que chegassem antes disso eram perdidas, já que o socket só existe
// depois que a página carrega (ver ensureAllWhatsAppStarted em lib/whatsapp/client.ts).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // "[lento]" no log: consultas demoradas e servidor travado.
    const { startPerfMonitor } = await import("@/lib/perf-monitor");
    await startPerfMonitor();
    const { ensureAllWhatsAppStarted } = await import("@/lib/whatsapp/client");
    console.log("Reconectando linhas de WhatsApp já pareadas (boot do servidor)...");
    await ensureAllWhatsAppStarted().catch((err) => {
      console.error("Falha ao reconectar WhatsApp no boot:", err);
    });
    // Apaga arquivo de conversa com mais de 20 dias, pro volume não encher.
    const { startMediaCleanup } = await import("@/lib/whatsapp/cleanup");
    startMediaCleanup();
    // Financeiro/Produtos: busca os dados da loja no AlphaDashboard (só com as
    // variáveis ALPHA_DASHBOARD_* configuradas).
    const { startAlphaImport } = await import("@/lib/erp/alpha/loop");
    startAlphaImport();
  }
}
