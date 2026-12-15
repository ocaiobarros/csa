// API de NOTAS (paridade MF-011b). Privadas por usuário; busca server-side; edição;
// arquivamento; auditoria; vínculo OPCIONAL ao documento existente (não duplica arquivo).
// SANITIZAÇÃO: o conteúdo é armazenado como TEXTO — tags HTML são removidas ao salvar
// (defesa em profundidade) e o app NUNCA o renderiza como HTML → XSS impossível.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { sharedResourceIds } from "../lib/sharing";

// Remove tags HTML e neutraliza construções perigosas. O conteúdo vira texto puro.
function sanitizeText(input: string): string {
  return input
    .replace(/<!--[\s\S]*?-->/g, "")                 // comentários
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)[\s\S]*?<\s*\/\s*\1\s*>/gi, "") // blocos perigosos
    .replace(/<[^>]*>/g, "")                          // qualquer tag restante
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "") // handlers inline órfãos
    .replace(/javascript:/gi, "")
    .slice(0, 20000);
}

const createSchema = z.object({
  title: z.string().trim().max(200).optional(),
  content: z.string().max(20000).optional(),
  document_id: z.string().uuid().nullable().optional(),
});
// PATCH NÃO permite trocar document_id: sem re-escopo por dono, um editor poderia
// vincular a nota a um documento de OUTRO usuário (isolamento). Só título/conteúdo.
const updateSchema = z.object({
  title: z.string().trim().max(200).optional(),
  content: z.string().max(20000).optional(),
});

export async function noteRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  // Busca server-side (título + conteúdo). Arquivadas fora por padrão. Inclui as
  // notas COMPARTILHADAS comigo (MF-012) — resolvidas pela camada central de sharing.
  app.get("/api/notes", async (req, reply) => {
    const me = req.authUser!.id;
    const q = (req.query as { q?: string }).q?.trim();
    const shared = await sharedResourceIds(me, "note");
    const params: unknown[] = [me, shared];
    let where = "(n.user_id = $1 OR n.id = ANY($2::uuid[])) AND n.archived_at IS NULL";
    if (q) {
      params.push(`%${q.toLowerCase()}%`);
      where += ` AND (lower(n.title) LIKE $${params.length} OR lower(n.content) LIKE $${params.length})`;
    }
    const { rows } = await query(
      `SELECT n.id, n.title, n.content, n.document_id, n.created_at, n.updated_at,
              d.filename AS document_filename,
              (n.user_id = $1) AS is_owner,
              CASE WHEN n.user_id = $1 THEN 'owner'
                   ELSE (SELECT s.role FROM public.resource_shares s
                          WHERE s.resource_type='note' AND s.resource_id=n.id
                            AND s.member_user_id=$1 AND s.status='active') END AS role,
              CASE WHEN n.user_id = $1 THEN NULL ELSE op.full_name END AS owner_name
         FROM public.notes n
         LEFT JOIN public.documents d ON d.id = n.document_id AND d.user_id = n.user_id
         LEFT JOIN public.profiles op ON op.id = n.user_id
        WHERE ${where} ORDER BY n.updated_at DESC LIMIT 200`, params);
    return reply.send({ notes: rows });
  });

  app.post("/api/notes", async (req, reply) => {
    const p = createSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { title, content, document_id } = p.data;
    const row = await one<{ id: string }>(
      `INSERT INTO public.notes (user_id, title, content, document_id)
       VALUES ($1,$2,$3,(SELECT id FROM public.documents WHERE id=$4 AND user_id=$1))
       RETURNING id, title, content, document_id, created_at, updated_at`,
      [req.authUser!.id, sanitizeText(title ?? ""), sanitizeText(content ?? ""), document_id ?? null]);
    await query(`INSERT INTO public.note_audit (note_id, user_id, action) VALUES ($1,$2,'create')`, [row!.id, req.authUser!.id]);
    return reply.code(201).send({ note: row });
  });

  app.patch("/api/notes/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const p = updateSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const fields = p.data as Record<string, unknown>;
    if ("title" in fields) fields.title = sanitizeText(String(fields.title ?? ""));
    if ("content" in fields) fields.content = sanitizeText(String(fields.content ?? ""));
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });
    const me = req.authUser!.id;
    const sets: string[] = [], params: unknown[] = [];
    for (const k of keys) { params.push(fields[k]); sets.push(`${k}=$${params.length}`); }
    sets.push("updated_at=now()");
    params.push(id.data); const idIdx = params.length;
    params.push(me); const meIdx = params.length;
    // Dono OU editor (MF-012): viewer não escreve. Escopo centralizado inline (via EXISTS).
    const row = await one(
      `UPDATE public.notes SET ${sets.join(", ")}
        WHERE id=$${idIdx} AND archived_at IS NULL
          AND (user_id=$${meIdx} OR EXISTS (
                SELECT 1 FROM public.resource_shares s
                 WHERE s.resource_type='note' AND s.resource_id=$${idIdx}
                   AND s.member_user_id=$${meIdx} AND s.role='editor' AND s.status='active'))
        RETURNING id, title, content, document_id, created_at, updated_at`, params);
    if (!row) return reply.code(404).send({ error: "Nota não encontrada ou sem permissão de edição" });
    await query(`INSERT INTO public.note_audit (note_id, user_id, action) VALUES ($1,$2,'update')`, [id.data, me]);
    return reply.send({ note: row });
  });

  // Arquivar (soft delete) — some da lista, mas não some do banco/auditoria.
  app.delete("/api/notes/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const row = await one<{ id: string }>(
      `UPDATE public.notes SET archived_at=now(), updated_at=now()
        WHERE id=$1 AND user_id=$2 AND archived_at IS NULL RETURNING id`, [id.data, req.authUser!.id]);
    if (!row) return reply.code(404).send({ error: "Nota não encontrada" });
    await query(`INSERT INTO public.note_audit (note_id, user_id, action) VALUES ($1,$2,'archive')`, [id.data, req.authUser!.id]);
    return reply.send({ ok: true, archived: true });
  });

  app.post("/api/notes/:id/restore", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const row = await one<{ id: string }>(
      `UPDATE public.notes SET archived_at=NULL, updated_at=now()
        WHERE id=$1 AND user_id=$2 AND archived_at IS NOT NULL RETURNING id`, [id.data, req.authUser!.id]);
    if (!row) return reply.code(404).send({ error: "Nota não encontrada ou não arquivada" });
    await query(`INSERT INTO public.note_audit (note_id, user_id, action) VALUES ($1,$2,'restore')`, [id.data, req.authUser!.id]);
    return reply.send({ ok: true, restored: true });
  });
}
