// Rótulos legíveis de PROVENIÊNCIA (Fase 2). Puro. Traduz o `source` técnico e o
// motivo de revisão em algo que o usuário entende no detalhe do lançamento.
import { reviewReason, type ReviewReason } from "../ai/categorize";

export interface OriginLabel { key: string; label: string; icon: string }

/** Origem do lançamento a partir do `source` técnico + mime do documento. */
export function originLabel(source: string, documentMime: string | null): OriginLabel {
  const s = (source || "").toLowerCase();
  const mime = (documentMime || "").toLowerCase();
  if (s === "whatsapp-foto" || s === "whatsapp") {
    if (mime.startsWith("image/")) return { key: "whatsapp_image", label: "Imagem enviada no WhatsApp", icon: "image" };
    if (mime === "application/pdf") return { key: "whatsapp_statement", label: "Extrato/comprovante (PDF) no WhatsApp", icon: "file-text" };
    if (mime.startsWith("audio/")) return { key: "whatsapp_audio", label: "Áudio no WhatsApp", icon: "mic" };
    return { key: "whatsapp", label: "WhatsApp", icon: "message-circle" };
  }
  if (s === "whatsapp-texto" || s === "text") return { key: "text", label: "Texto no WhatsApp", icon: "type" };
  if (s === "app" || s === "manual") return { key: "manual", label: "Cadastro manual", icon: "pencil" };
  return { key: s || "unknown", label: source || "Origem desconhecida", icon: "help-circle" };
}

const REASON_LABELS: Record<Exclude<ReviewReason, null>, string> = {
  payment_processor: "Processador de pagamento — o destino real do gasto é desconhecido",
  person_no_context: "Transferência PIX a uma pessoa, sem contexto suficiente para categorizar",
  unknown_merchant: "Estabelecimento ainda não reconhecido pelas regras",
  no_evidence: "Sem descrição/evidência suficiente para classificar",
};

/** Motivo legível de um lançamento estar em revisão (§3). null se não há motivo. */
export function reviewReasonLabel(description: string): { key: ReviewReason; label: string } | null {
  const r = reviewReason(description);
  if (!r) return null;
  return { key: r, label: REASON_LABELS[r] };
}
