// API de COMPARTILHAMENTO granular (MF-012). O dono compartilha um recurso específico
// (ex.: uma nota) com outro usuário do CSA-Infra+, como viewer ou editor; pode alterar o
// papel e revogar. Tudo auditado. Só o DONO gerencia os compartilhamentos do recurso.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one, withTransaction } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { isShareable, ownsResource, auditShare } from "../lib/sharing";

const shareSchema = z.object({
  resource_type: z.string().trim().min(1).max(40),
  resource_id: z.string().uuid(),
  email: z.string().trim().email().max(200),
  role: z.enum(["viewer", "editor"]),
});

export async function shareRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  // Compartilha (ou atualiza o papel de) um recurso do DONO com um usuário por e-mail.
  app.post("/api/shares", async (req, reply) => {
    const p = shareSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { resource_type, resource_id, email, role } = p.data;
    const me = req.authUser!.id;

    if (!isShareable(resource_type)) return reply.code(400).send({ error: "Tipo de recurso não compartilhável." });
    if (!(await ownsResource(me, resource_type, resource_id)))
      return reply.code(404).send({ error: "Recurso não encontrado (ou você não é o dono)." });

    const member = await one<{ id: string }>("SELECT id FROM public.users WHERE lower(email)=lower($1)", [email]);
    if (!member) return reply.code(404).send({ error: "Não encontrei um usuário do CSA-Infra+ com esse e-mail." });
    if (member.id === me) return reply.code(400).send({ error: "Você já é o dono deste recurso." });

    // Mutação + auditoria ATÔMICAS (mesma transação).
    const row = await withTransaction(async (client) => {
      const r = await client.query<{ id: string; role: string }>(
        `INSERT INTO public.resource_shares (resource_type, resource_id, owner_user_id, member_user_id, role)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (resource_type, resource_id, member_user_id) WHERE status='active'
           DO UPDATE SET role=EXCLUDED.role, updated_at=now()
         RETURNING id, role`,
        [resource_type, resource_id, me, member.id, role],
      );
      await auditShare(me, resource_type, resource_id, "share", member.id, { role }, client);
      return r.rows[0];
    });
    return reply.code(201).send({ share: { id: row.id, role: row.role, member: { email } } });
  });

  // Lista quem tem acesso a um recurso que EU possuo (para o diálogo de compartilhar).
  app.get("/api/shares", async (req, reply) => {
    const q = z.object({ resource_type: z.string().min(1), resource_id: z.string().uuid() }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "Parâmetros inválidos" });
    const me = req.authUser!.id;
    if (!(await ownsResource(me, q.data.resource_type, q.data.resource_id)))
      return reply.code(404).send({ error: "Recurso não encontrado (ou você não é o dono)." });
    const { rows } = await query(
      `SELECT s.id, s.role, s.created_at, u.email, pr.full_name
         FROM public.resource_shares s
         JOIN public.users u ON u.id = s.member_user_id
         LEFT JOIN public.profiles pr ON pr.id = s.member_user_id
        WHERE s.resource_type=$1 AND s.resource_id=$2 AND s.status='active'
        ORDER BY s.created_at`,
      [q.data.resource_type, q.data.resource_id],
    );
    return reply.send({ members: rows });
  });

  // Recursos compartilhados COMIGO (por tipo) — para telas mostrarem "compartilhado comigo".
  app.get("/api/shares/shared-with-me", async (req, reply) => {
    const type = (req.query as { resource_type?: string }).resource_type;
    const me = req.authUser!.id;
    const params: unknown[] = [me];
    let typeCond = "";
    if (type) { params.push(type); typeCond = " AND s.resource_type=$2"; }
    const { rows } = await query(
      `SELECT s.id, s.resource_type, s.resource_id, s.role, u.email AS owner_email, pr.full_name AS owner_name
         FROM public.resource_shares s
         JOIN public.users u ON u.id = s.owner_user_id
         LEFT JOIN public.profiles pr ON pr.id = s.owner_user_id
        WHERE s.member_user_id=$1 AND s.status='active'${typeCond}
          -- não mostra share de recurso já removido/arquivado (evita metadado stale)
          AND CASE s.resource_type
                WHEN 'note' THEN EXISTS (SELECT 1 FROM public.notes n WHERE n.id=s.resource_id AND n.archived_at IS NULL)
                WHEN 'project' THEN EXISTS (SELECT 1 FROM public.projects p WHERE p.id=s.resource_id)
                WHEN 'commitment' THEN EXISTS (SELECT 1 FROM public.commitments c WHERE c.id=s.resource_id)
                WHEN 'account' THEN EXISTS (SELECT 1 FROM public.accounts a WHERE a.id=s.resource_id AND a.archived_at IS NULL)
                ELSE false END
        ORDER BY s.created_at DESC`,
      params,
    );
    return reply.send({ shares: rows });
  });

  // Altera o papel de um compartilhamento (só o dono).
  app.patch("/api/shares/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const p = z.object({ role: z.enum(["viewer", "editor"]) }).safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const me = req.authUser!.id;
    const row = await withTransaction(async (client) => {
      const r = await client.query<{ resource_type: string; resource_id: string; member_user_id: string }>(
        `UPDATE public.resource_shares SET role=$1, updated_at=now()
          WHERE id=$2 AND owner_user_id=$3 AND status='active'
          RETURNING resource_type, resource_id, member_user_id`,
        [p.data.role, id.data, me],
      );
      const rw = r.rows[0];
      if (rw) await auditShare(me, rw.resource_type, rw.resource_id, "role_change", rw.member_user_id, { role: p.data.role }, client);
      return rw ?? null;
    });
    if (!row) return reply.code(404).send({ error: "Compartilhamento não encontrado" });
    return reply.send({ ok: true, role: p.data.role });
  });

  // Revoga o acesso (só o dono). Mantém histórico (status='revoked').
  app.delete("/api/shares/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const me = req.authUser!.id;
    const row = await withTransaction(async (client) => {
      const r = await client.query<{ resource_type: string; resource_id: string; member_user_id: string }>(
        `UPDATE public.resource_shares SET status='revoked', revoked_at=now(), updated_at=now()
          WHERE id=$1 AND owner_user_id=$2 AND status='active'
          RETURNING resource_type, resource_id, member_user_id`,
        [id.data, me],
      );
      const rw = r.rows[0];
      if (rw) await auditShare(me, rw.resource_type, rw.resource_id, "revoke", rw.member_user_id, {}, client);
      return rw ?? null;
    });
    if (!row) return reply.code(404).send({ error: "Compartilhamento não encontrado" });
    return reply.code(200).send({ ok: true, revoked: true });
  });
}
