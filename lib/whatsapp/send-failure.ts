import { whatsappLineLabel, type WhatsAppLineId } from "./lines";

// Por que uma mensagem não saiu. Antes toda falha virava "confira a conexão",
// mesmo com a linha conectada — e o motivo só aparecia no log do Railway.
export type SendFailure = {
  kind: "offline" | "timeout" | "refused" | "rate" | "disk" | "unknown";
  // Código do WhatsApp (recusa) ou resumo técnico (desconhecido).
  detail?: string;
};

type SendError = { message?: unknown; code?: unknown; data?: unknown; output?: { statusCode?: unknown } };

// O detalhe vai pra tela e pro log: sem número comprido (telefone, @lid).
const withoutNumbers = (text: string) => text.replace(/\d{6,}/g, "…").slice(0, 120);

export function classifySendError(err: unknown): SendFailure {
  const e = (err ?? {}) as SendError;
  const message = typeof e.message === "string" ? e.message : String(err);
  // Volume do Railway cheio: sem gravar a chave do contato, não dá pra enviar.
  if (e.code === "ENOSPC") return { kind: "disk" };
  // Recusa do WhatsApp (assertNodeErrorFree do Baileys): o código vem em data.
  // Contato novo passa por aqui — antes da primeira mensagem a linha pede ao
  // WhatsApp as chaves de criptografia dele.
  if (typeof e.data === "number" && Number.isFinite(e.data)) {
    return { kind: e.data === 429 ? "rate" : "refused", detail: String(e.data) };
  }
  if (message === "Timed Out") return { kind: "timeout" };
  if (message === "Connection Closed" || e.output?.statusCode === 428) return { kind: "offline" };
  return { kind: "unknown", detail: withoutNumbers(message) };
}

export function sendFailureText(line: WhatsAppLineId, failure: SendFailure | undefined): string {
  const label = whatsappLineLabel(line);
  switch (failure?.kind) {
    case "offline":
      return `A ${label} caiu na hora do envio e a mensagem não saiu. Espere ela voltar a ficar Conectada e tente de novo.`;
    case "timeout":
      return `A ${label} está conectada, mas o WhatsApp não respondeu a tempo e a mensagem não saiu. Tente de novo em um minuto ou mande pela outra linha.`;
    case "refused":
      return `A ${label} está conectada, mas o WhatsApp recusou o envio pra esse número (código ${failure.detail}). Mande pela outra linha ou pelo celular da ${label}.`;
    case "rate":
      return `O WhatsApp limitou a ${label} por excesso de envios (código 429). Espere alguns minutos antes de tentar de novo.`;
    case "disk":
      return "O armazenamento do CRM está cheio e a mensagem não saiu. Avise o gerente.";
    default:
      return `A mensagem não saiu pela ${label}${failure?.detail ? ` (motivo: ${failure.detail})` : ""}. Tente de novo ou mande pela outra linha.`;
  }
}
