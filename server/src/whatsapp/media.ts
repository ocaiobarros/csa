// Mídia recebida no WhatsApp (imagem, PDF, documento) → vira um documento do
// usuário. O áudio NÃO passa por aqui: ele é transcrito e roteado como texto.

import { logSystem } from "../lib/syslog";
import { isAllowedMime, sanitizeFilename, MAX_DOCUMENT_BYTES } from "../lib/storage";
import { findUserByPhone } from "./router";
import { captionWantsDelete } from "./statementActions";
import { persistAndQueueDocument } from "../ingest/ingestDocument";

const fmtSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export interface IncomingMedia {
  bytes: Buffer;
  mime: string;
  /** Nome sugerido pelo remetente (documentMessage traz; imagem não). */
  filename?: string;
  /** Legenda da imagem/documento, se houver. */
  caption?: string;
}

/**
 * Guarda a mídia como documento do dono do telefone. Devolve a resposta pronta
 * em pt-BR — inclusive nos casos de recusa (sem conta, plano inativo, tipo ou
 * tamanho), para o remetente nunca ficar no vácuo.
 */
export async function handleIncomingMedia(source: string, phone: string, media: IncomingMedia): Promise<string> {
  const user = await findUserByPhone(phone);
  if (!user) {
    await logSystem(source, "warn", "Mídia de número sem cadastro", { phone_number: phone });
    return `Não achei uma conta do CSA-Infra+ Money com este número. 🧉\n\nConfira se o número ${phone} está salvo em "Meu Perfil" no site.`;
  }
  if (user.subscription_status !== "active") {
    await logSystem(source, "warn", "Mídia bloqueada: assinatura inativa",
      { subscription_status: user.subscription_status }, user.id);
    return "Sua assinatura não está ativa, então não consigo guardar arquivos por aqui. Regularize no site e voltamos na hora. 🧉";
  }

  const mime = (media.mime || "application/octet-stream").split(";")[0].trim();
  if (!isAllowedMime(mime)) {
    await logSystem(source, "warn", "Mídia de tipo não suportado", { mime }, user.id);
    return "Esse tipo de arquivo eu não consigo guardar. Mando bem com imagem, PDF, Word, Excel e txt. 🧉";
  }
  if (media.bytes.length > MAX_DOCUMENT_BYTES) {
    await logSystem(source, "warn", "Mídia acima do limite", { size: media.bytes.length }, user.id);
    return `Esse arquivo é grande demais (o limite é 15 MB). Manda uma versão menor. 🧉`;
  }
  if (media.bytes.length === 0) return "O arquivo chegou vazio aqui. Tenta mandar de novo. 🧉";

  // A legenda vira o nome quando o WhatsApp não manda nenhum (foto, por ex.).
  const wantsDelete = captionWantsDelete(media.caption);
  const nomeBase = media.filename || media.caption || `whatsapp-${new Date().toISOString().slice(0, 10)}`;
  const filename = sanitizeFilename(nomeBase, mime);

  // ---------- Ingestão UNIFICADA + API HEAVY-WORK-FREE (§3) ----------
  // Mesma pipeline do upload web (persistAndQueueDocument): disco → hash → dedup
  // por conteúdo → persistir → ENFILEIRAR import_job. O request NÃO processa
  // PDF/OCR/Vision/IA inline; um worker drena a fila e notifica o resultado.
  const result = await persistAndQueueDocument({
    userId: user.id, bytes: media.bytes, mime, filename,
    docSource: "whatsapp", source, replyPhone: phone, wantsDelete,
  });
  if (result.status === "disk_full") {
    return "Estou com o armazenamento quase cheio aqui e não consigo guardar o arquivo agora com segurança. Já avisei o suporte — tenta de novo em breve. 🧉";
  }
  if (result.status === "duplicate") {
    return `📄 Esse arquivo eu já recebi antes (mesmo conteúdo) — não vou duplicar os lançamentos. 🧉\nEle está em "Documentos".`;
  }

  return wantsDelete
    ? `📄 Recebi! Já estou lendo o extrato pra localizar os lançamentos a excluir — te confirmo em instantes. 🧉`
    : `📄 Recebi seu arquivo! Guardei e estou processando os lançamentos — te mando o resultado em instantes. 🧉`;
}
