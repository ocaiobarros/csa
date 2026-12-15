import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveSubscription } from "../auth/middleware";
import {
  MAX_DOCUMENT_BYTES,
  isAllowedMime,
  sanitizeFilename,
  resolveDocumentPath,
  deleteDocumentFile,
} from "../lib/storage";
import { persistAndQueueDocument } from "../ingest/ingestDocument";

const listSchema = z.object({
  q: z.string().trim().max(120).optional(),                       // busca: nome + descrição extraída (transações vinculadas)
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  type: z.enum(["image", "pdf", "sheet", "doc", "other"]).optional(),
  source: z.enum(["whatsapp", "app"]).optional(),
  status: z.enum(["completed", "review", "failed", "processing", "none"]).optional(), // situação de processamento
  linked: z.enum(["yes", "no"]).optional(),                        // tem lançamento vinculado?
  sort: z.enum(["recent", "oldest", "name", "largest"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

// mime → família de tipo (para o filtro/ícone).
const TYPE_MIME_SQL = `CASE
  WHEN mime LIKE 'image/%' THEN 'image'
  WHEN mime = 'application/pdf' THEN 'pdf'
  WHEN mime LIKE '%sheet%' OR mime LIKE '%excel%' OR mime = 'text/csv' THEN 'sheet'
  WHEN mime LIKE '%word%' OR mime LIKE '%document%' THEN 'doc'
  ELSE 'other' END`;

const MAX_MB = Math.round(MAX_DOCUMENT_BYTES / 1024 / 1024);

// @fastify/multipart sinaliza o estouro de fileSize com este code.
function isFileTooLarge(err: unknown): boolean {
  return (err as { code?: string })?.code === "FST_REQ_FILE_TOO_LARGE";
}

interface DocRow {
  id: string;
  filename: string;
  mime: string;
  size: string;
  storage_path: string;
  source: string;
  created_at: Date;
}

export async function documentRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);

  // Arquivo financeiro: busca/filtros/ordenação/paginação NO SERVIDOR. Cruza import_jobs
  // (situação de processamento) e transactions (vínculo + descrição extraída p/ busca).
  // Arquivados (deleted_at) nunca aparecem. Sempre escopado ao user_id.
  app.get("/api/documents", async (req, reply) => {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "Filtros inválidos" });
    const { q, from, to, type, source, status, linked, sort, limit, offset } = parsed.data;
    const uid = req.authUser!.id;

    const conds = ["d.user_id = $1", "d.deleted_at IS NULL"];
    const params: unknown[] = [uid];
    const add = (v: unknown) => { params.push(v); return `$${params.length}`; };

    if (from) conds.push(`d.created_at >= ${add(from)}::date`);
    if (to) conds.push(`d.created_at < (${add(to)}::date + 1)`);
    if (type) conds.push(`${TYPE_MIME_SQL.replace(/mime/g, "d.mime")} = ${add(type)}`);
    if (source) conds.push(`d.source = ${add(source)}`);
    // busca: nome do arquivo OU descrição extraída dos lançamentos vinculados.
    if (q) {
      const p = add(`%${q.toLowerCase()}%`);
      conds.push(`(lower(d.filename) LIKE ${p} OR EXISTS (
        SELECT 1 FROM public.transactions tx WHERE tx.document_id = d.id AND tx.user_id = d.user_id
          AND lower(coalesce(tx.description,'')) LIKE ${p}))`);
    }
    if (linked === "yes") conds.push(`EXISTS (SELECT 1 FROM public.transactions tx WHERE tx.document_id = d.id)`);
    if (linked === "no") conds.push(`NOT EXISTS (SELECT 1 FROM public.transactions tx WHERE tx.document_id = d.id)`);
    // situação de processamento via o job mais recente do documento (por sha).
    if (status) {
      const jobStatus = status === "completed" ? "COMPLETED" : status === "review" ? "REVIEW_REQUIRED" : status === "failed" ? "FAILED" : null;
      if (status === "none") conds.push(`NOT EXISTS (SELECT 1 FROM public.import_jobs j WHERE j.content_sha256 = d.content_sha256 AND j.tenant_id = d.user_id)`);
      else if (status === "processing") conds.push(`EXISTS (SELECT 1 FROM public.import_jobs j WHERE j.content_sha256 = d.content_sha256 AND j.tenant_id = d.user_id AND j.status NOT IN ('COMPLETED','REVIEW_REQUIRED','FAILED'))`);
      else if (jobStatus) conds.push(`EXISTS (SELECT 1 FROM public.import_jobs j WHERE j.content_sha256 = d.content_sha256 AND j.tenant_id = d.user_id AND j.status = ${add(jobStatus)})`);
    }

    const orderBy = sort === "oldest" ? "d.created_at ASC" : sort === "name" ? "lower(d.filename) ASC" : sort === "largest" ? "d.size DESC" : "d.created_at DESC";
    const lim = limit ?? 20;
    const off = offset ?? 0;
    const where = conds.join(" AND ");

    // total (paginação) — mesma cláusula.
    const totalRow = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM public.documents d WHERE ${where}`, params);

    const rows = (await query(
      `SELECT d.id, d.filename, d.mime, d.size, d.source, d.created_at,
              ${TYPE_MIME_SQL.replace(/mime/g, "d.mime")} AS type_family,
              (SELECT COUNT(*)::int FROM public.transactions tx WHERE tx.document_id = d.id) AS linked_tx,
              (SELECT tx.id FROM public.transactions tx WHERE tx.document_id = d.id ORDER BY tx.source_sequence NULLS LAST LIMIT 1) AS sample_tx_id,
              (SELECT j.status FROM public.import_jobs j WHERE j.content_sha256 = d.content_sha256 AND j.tenant_id = d.user_id ORDER BY j.created_at DESC LIMIT 1) AS job_status
         FROM public.documents d
        WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT ${add(lim)} OFFSET ${add(off)}`,
      params)).rows;

    return reply.send({ documents: rows, total: totalRow?.n ?? 0, limit: lim, offset: off });
  });

  // Upload multipart. Exclusivo de assinantes ativos (recurso pago) — trial e
  // planos inativos não podem enviar. O limite de bytes é aplicado pelo
  // @fastify/multipart (fileSize), que aborta o stream em vez de bufferizar.
  app.post("/api/documents", { preHandler: requireActiveSubscription }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: MAX_DOCUMENT_BYTES } });
    if (!file) return reply.code(400).send({ error: "Envie um arquivo no campo 'file'" });

    const mime = file.mimetype || "application/octet-stream";
    if (!isAllowedMime(mime)) {
      return reply.code(415).send({ error: `Tipo não suportado: ${mime}. Aceito imagem, PDF, Office, txt e csv.` });
    }

    // Estourar o fileSize faz o toBuffer() lançar; sem distinguir esse erro, o
    // cliente recebia um 400 genérico em vez de saber que o problema é tamanho.
    let bytes: Buffer;
    try {
      bytes = await file.toBuffer();
    } catch (err) {
      if (isFileTooLarge(err) || file.file.truncated) {
        return reply.code(413).send({ error: `Arquivo maior que o limite de ${MAX_MB} MB` });
      }
      req.log.warn({ err }, "Falha ao ler upload");
      return reply.code(400).send({ error: "Falha ao ler o arquivo" });
    }
    if (file.file.truncated || bytes.length > MAX_DOCUMENT_BYTES) {
      return reply.code(413).send({ error: `Arquivo maior que o limite de ${MAX_MB} MB` });
    }
    if (bytes.length === 0) return reply.code(400).send({ error: "Arquivo vazio" });

    const filename = sanitizeFilename(file.filename, mime);
    // Ingestão UNIFICADA (mesma pipeline do WhatsApp): persiste com content_sha256
    // E enfileira o import_job. Sem isto, o arquivo ficava "avulso" (nunca processado).
    const result = await persistAndQueueDocument({
      userId: req.authUser!.id, bytes, mime, filename, docSource: "app", source: "app",
    });
    if (result.status === "disk_full") {
      return reply.code(507).send({ error: "Armazenamento cheio no momento. Tente novamente em breve." });
    }
    const row = await one(
      `SELECT id, filename, mime, size, source, created_at
         FROM public.documents WHERE id=$1 AND user_id=$2`,
      [result.documentId, req.authUser!.id],
    );
    if (result.status === "duplicate") {
      // Mesmo conteúdo já enviado — não duplica; devolve o documento existente.
      return reply.code(200).send({ document: row, duplicate: true });
    }
    return reply.code(201).send({ document: row, processing: true });
  });

  // Download autenticado e escopado: a query já filtra por user_id, então o
  // documento de outra conta responde 404 mesmo com o uuid certo.
  app.get("/api/documents/:id/download", async (req, reply) => {
    const { id } = req.params as { id: string };
    const doc = await one<DocRow>(
      "SELECT id, filename, mime, size, storage_path FROM public.documents WHERE id=$1 AND user_id=$2",
      [id, req.authUser!.id],
    );
    if (!doc) return reply.code(404).send({ error: "Documento não encontrado" });

    const abs = resolveDocumentPath(doc.storage_path, req.authUser!.id);
    if (!abs) {
      req.log.error({ id, storage_path: doc.storage_path }, "Documento no banco sem arquivo no disco");
      return reply.code(410).send({ error: "Arquivo não está mais disponível" });
    }

    // attachment + nosniff: nada é renderizado no navegador. Um .html ou svg
    // enviado por um usuário não vira XSS no nosso domínio.
    reply
      .header("Content-Type", doc.mime)
      .header("Content-Length", doc.size)
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
    return reply.send(createReadStream(abs));
  });

  // PREVIEW inline seguro (imagem/PDF renderizam no app; resto vira attachment).
  // Autorizado por user_id, nunca URL pública, nosniff + no-store.
  app.get("/api/documents/:id/preview", async (req, reply) => {
    const { id } = req.params as { id: string };
    const doc = await one<DocRow>(
      "SELECT id, filename, mime, size, storage_path FROM public.documents WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL",
      [id, req.authUser!.id]);
    if (!doc) return reply.code(404).send({ error: "Documento não encontrado" });
    const abs = resolveDocumentPath(doc.storage_path, req.authUser!.id);
    if (!abs) return reply.code(410).send({ error: "Arquivo indisponível" });
    const previewable = doc.mime.startsWith("image/") || doc.mime === "application/pdf";
    reply
      .header("Content-Type", doc.mime)
      .header("Content-Length", doc.size)
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, no-store")
      .header("Content-Disposition", `${previewable ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
    return reply.send(createReadStream(abs));
  });

  // DETALHE de processamento — linha do tempo (import_job), evidência de extração e
  // RESULTADO real: quantos lançamentos, entradas, saídas, período e reconciliação;
  // + os lançamentos vinculados. Tudo do próprio usuário. Alimenta o drawer.
  app.get("/api/documents/:id/detail", async (req, reply) => {
    const { id } = req.params as { id: string };
    const uid = req.authUser!.id;
    const doc = await one<{
      id: string; filename: string; mime: string; size: string; source: string; created_at: string;
      content_sha256: string | null; extract_parser: string | null; extract_parser_version: string | null; extract_evidence: unknown;
    }>(`SELECT id, filename, mime, size, source, created_at, content_sha256, extract_parser, extract_parser_version, extract_evidence
          FROM public.documents WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [id, uid]);
    if (!doc) return reply.code(404).send({ error: "Documento não encontrado" });
    const job = doc.content_sha256 ? await one<{ status: string; error_code: string | null; error_detail: string | null; rows_detected: number | null; rows_written: number | null; layout_id: string | null; created_at: string; started_at: string | null; finished_at: string | null }>(
      `SELECT status, error_code, error_detail, rows_detected, rows_written, layout_id, created_at, started_at, finished_at
         FROM public.import_jobs WHERE content_sha256=$1 AND tenant_id=$2 ORDER BY created_at DESC LIMIT 1`, [doc.content_sha256, uid]) : null;
    const summary = await one<{ count: number; income: number; expense: number; from: string | null; to: string | null }>(
      `SELECT COUNT(*)::int count,
              COALESCE(SUM(amount) FILTER (WHERE type='income'),0)::float income,
              COALESCE(SUM(amount) FILTER (WHERE type='expense'),0)::float expense,
              MIN(transaction_date)::text AS "from", MAX(transaction_date)::text AS "to"
         FROM public.transactions WHERE document_id=$1 AND user_id=$2`, [id, uid]);
    const { rows: txns } = await query(
      `SELECT id, type, category, description, amount, transaction_date, movement_class, category_status
         FROM public.transactions WHERE document_id=$1 AND user_id=$2
        ORDER BY transaction_date DESC, id DESC LIMIT 100`, [id, uid]);
    return reply.send({ document: doc, job, summary, txns });
  });

  // Exclusão pelo usuário = ARQUIVAMENTO (soft delete). Documento que é EVIDÊNCIA de
  // lançamento NUNCA é apagado fisicamente por clique comum: some da lista, mas o
  // arquivo, o vínculo e a trilha permanecem. A remoção física definitiva só existe via
  // operação administrativa explícita (POST .../purge), abaixo.
  app.delete("/api/documents/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const reason = ((req.body as { reason?: string } | null)?.reason ?? "").slice(0, 300) || null;
    const doc = await one<{ id: string; deleted_at: string | null }>(
      "SELECT id, deleted_at FROM public.documents WHERE id=$1 AND user_id=$2",
      [id, req.authUser!.id]);
    if (!doc) return reply.code(404).send({ error: "Documento não encontrado" });
    const linked = await one<{ n: number }>(
      "SELECT count(*)::int n FROM public.transactions WHERE document_id=$1 AND user_id=$2", [id, req.authUser!.id]);
    if (!doc.deleted_at) {
      await query(
        "UPDATE public.documents SET deleted_at=now(), deleted_by='user', deleted_reason=$3 WHERE id=$1 AND user_id=$2",
        [id, req.authUser!.id, reason]);
      await query(
        `INSERT INTO public.document_audit (document_id, user_id, action, reason, actor, linked_tx)
         VALUES ($1,$2,'archive',$3,'user',$4)`, [id, req.authUser!.id, reason, linked!.n]);
    }
    // Resposta honesta: informa que foi ARQUIVADO e que os lançamentos seguem com a evidência.
    return reply.send({ ok: true, archived: true, linked_transactions: linked!.n });
  });

  // RESTAURAR documento arquivado.
  app.post("/api/documents/:id/restore", async (req, reply) => {
    const { id } = req.params as { id: string };
    const doc = await one<{ id: string }>(
      "UPDATE public.documents SET deleted_at=NULL, deleted_by=NULL, deleted_reason=NULL WHERE id=$1 AND user_id=$2 AND deleted_at IS NOT NULL RETURNING id",
      [id, req.authUser!.id]);
    if (!doc) return reply.code(404).send({ error: "Documento não encontrado ou não está arquivado" });
    await query(`INSERT INTO public.document_audit (document_id, user_id, action, actor) VALUES ($1,$2,'restore','user')`, [id, req.authUser!.id]);
    return reply.send({ ok: true, restored: true });
  });

  // REMOÇÃO FÍSICA DEFINITIVA — operação administrativa explícita. Exige:
  //   • confirmação forte (confirm === filename EXATO no corpo);
  //   • documento previamente ARQUIVADO;
  //   • ZERO transações vinculadas (a FK RESTRICT também barra no banco);
  //   • auditoria registrada. Nunca acontece por clique comum.
  app.post("/api/documents/:id/purge", async (req, reply) => {
    const { id } = req.params as { id: string };
    const confirm = (req.body as { confirm?: string } | null)?.confirm ?? "";
    const doc = await one<DocRow & { deleted_at: string | null; filename: string }>(
      "SELECT id, storage_path, deleted_at, filename FROM public.documents WHERE id=$1 AND user_id=$2",
      [id, req.authUser!.id]);
    if (!doc) return reply.code(404).send({ error: "Documento não encontrado" });
    if (!doc.deleted_at) return reply.code(409).send({ error: "Arquive o documento antes de removê-lo definitivamente." });
    if (confirm !== doc.filename) return reply.code(428).send({ error: "Confirmação forte exigida: repita o nome exato do arquivo em 'confirm'." });
    const linked = await one<{ n: number }>("SELECT count(*)::int n FROM public.transactions WHERE document_id=$1", [id]);
    if ((linked!.n ?? 0) > 0) {
      return reply.code(409).send({ error: `Documento é evidência de ${linked!.n} lançamento(s). Não pode ser removido definitivamente.` });
    }
    await query(`INSERT INTO public.document_audit (document_id, user_id, action, actor, linked_tx) VALUES ($1,$2,'purge','user',0)`, [id, req.authUser!.id]);
    await query("DELETE FROM public.documents WHERE id=$1 AND user_id=$2", [id, req.authUser!.id]);
    deleteDocumentFile(doc.storage_path, req.authUser!.id);
    return reply.send({ ok: true, purged: true });
  });
}
