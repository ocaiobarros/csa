// Ingestão UNIFICADA de documento (web + WhatsApp). Antes, o upload web
// (POST /api/documents) apenas gravava o arquivo, sem calcular content_sha256
// nem enfileirar import_job → extratos enviados pela web NUNCA eram processados
// ("arquivo avulso"). Este helper centraliza: disco → hash → dedup → persistir
// → enfileirar, idêntico ao caminho do WhatsApp, para que as duas origens
// entrem na MESMA pipeline certificada.
import { createHash } from "node:crypto";
import { one } from "../db";
import { saveDocument } from "../lib/storage";
import { enqueueImportJob, type QueueClass } from "./importQueue";
import { metrics } from "../lib/metrics";
import { logSystem } from "../lib/syslog";
import { diskStatus } from "../lib/opsAlerts";

export interface IngestInput {
  userId: string;
  bytes: Buffer;
  mime: string;
  /** Já sanitizado pelo chamador. */
  filename: string;
  /** Valor PERSISTIDO em documents.source — CHECK aceita só 'app' | 'whatsapp'
   *  (migration 004). NÃO confundir com a origem operacional detalhada abaixo. */
  docSource: "app" | "whatsapp";
  /** Origem OPERACIONAL (job/log): 'app' | 'whatsapp-media' | 'whatsapp-cloud-media'…
   *  Livre por design; import_jobs.source não tem CHECK. */
  source: string;
  replyPhone?: string | null;
  wantsDelete?: boolean;
}

export type IngestResult =
  | { status: "queued"; documentId: string; contentSha256: string; jobId: string; filename: string }
  | { status: "duplicate"; documentId: string; contentSha256: string; filename: string }
  | { status: "disk_full" };

/**
 * Persiste o documento e enfileira o import_job (idempotente por conteúdo).
 * NÃO valida mime/tamanho/assinatura — isso é responsabilidade do chamador
 * (a validação difere entre HTTP e WhatsApp). Retorna o estado da ingestão.
 */
export async function persistAndQueueDocument(input: IngestInput): Promise<IngestResult> {
  // §L1: recusa CONTROLADA antes de o disco encher (protege a VM).
  if ((await diskStatus()).status === "critical") {
    await logSystem(input.source, "error", "Upload recusado: disco crítico", {}, input.userId);
    return { status: "disk_full" };
  }

  // Idempotência na ORIGEM (determinística): o MESMO arquivo, por conteúdo, não é
  // reimportado. Mata a causa nº 1 de duplicata — reenvio do mesmo extrato.
  const contentSha256 = createHash("sha256").update(input.bytes).digest("hex");
  const existing = await one<{ id: string }>(
    `SELECT id FROM public.documents WHERE user_id = $1 AND content_sha256 = $2 LIMIT 1`,
    [input.userId, contentSha256],
  );
  if (existing) {
    await logSystem(input.source, "info", "Arquivo reenviado (mesmo conteúdo) — ignorado", { sha: contentSha256.slice(0, 12) }, input.userId);
    return { status: "duplicate", documentId: existing.id, contentSha256, filename: input.filename };
  }

  const storagePath = saveDocument(input.userId, input.bytes, input.mime);
  // documents.source recebe docSource ('app'|'whatsapp' — respeita o CHECK);
  // a origem operacional detalhada vai só no log/job.
  const docRow = await one<{ id: string }>(
    `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [input.userId, input.filename, input.mime, input.bytes.length, storagePath, input.docSource, contentSha256],
  );
  const documentId = docRow!.id;
  await logSystem(input.source, "info", "Documento salvo", { mime: input.mime, size: input.bytes.length, doc_source: input.docSource }, input.userId);

  // Classe: imagem/scan → HEAVY (Vision); PDF/office → FAST (o worker reencaminha
  // p/ HEAVY se o PDF não tiver camada de texto confiável).
  const queueClass: QueueClass = input.mime.startsWith("image/") ? "HEAVY" : "FAST";
  const { id: jobId } = await enqueueImportJob({
    tenantId: input.userId, documentId, contentSha256,
    filename: input.filename, mime: input.mime, source: input.source,
    replyPhone: input.replyPhone ?? null, wantsDelete: input.wantsDelete ?? false,
    queueClass, correlationId: contentSha256.slice(0, 12),
  });
  metrics.counter("uploads_enqueued", 1, { class: queueClass });
  await logSystem(input.source, "info", "Import job enfileirado", { job_id: jobId, queue_class: queueClass }, input.userId);

  return { status: "queued", documentId, contentSha256, jobId, filename: input.filename };
}
