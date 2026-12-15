// API de PESSOAS/CONTATOS (paridade MF-005). CRUD escopado ao usuário. Isolamento total.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  role: z.enum(["payer", "payee", "both", "contact"]).optional(),
  is_company: z.boolean().optional(),
  document: z.string().trim().max(20).optional(),
  phone: z.string().trim().max(30).optional(),
  notes: z.string().trim().max(500).optional(),
});
const updateSchema = createSchema.partial();

export async function peopleRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  app.get("/api/people", async (req, reply) => {
    const q = (req.query as { q?: string }).q?.trim().toLowerCase();
    const params: unknown[] = [req.authUser!.id];
    let where = "p.user_id = $1";
    if (q) { params.push(`%${q}%`); where += ` AND lower(p.name) LIKE $${params.length}`; }
    const { rows } = await query(
      `SELECT p.id, p.name, p.role, p.is_company, p.document, p.phone, p.notes, p.created_at,
              (SELECT COUNT(*)::int FROM public.charges c WHERE c.person_id = p.id) AS charges_count
         FROM public.people p WHERE ${where} ORDER BY p.name ASC`, params);
    return reply.send({ people: rows });
  });

  app.post("/api/people", async (req, reply) => {
    const p = createSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { name, role, is_company, document, phone, notes } = p.data;
    const row = await one(
      `INSERT INTO public.people (user_id, name, role, is_company, document, phone, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, name, role, is_company, document, phone, notes, created_at`,
      [req.authUser!.id, name, role ?? "both", is_company ?? false, document ?? null, phone ?? null, notes ?? null]);
    return reply.code(201).send({ person: row });
  });

  app.patch("/api/people/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const p = updateSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const fields = p.data as Record<string, unknown>;
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });
    const sets: string[] = [], params: unknown[] = [];
    for (const k of keys) { params.push(fields[k]); sets.push(`${k}=$${params.length}`); }
    sets.push("updated_at=now()");
    params.push(id.data, req.authUser!.id);
    const row = await one(
      `UPDATE public.people SET ${sets.join(", ")}
        WHERE id=$${params.length - 1} AND user_id=$${params.length}
        RETURNING id, name, role, is_company, document, phone, notes, created_at`, params);
    if (!row) return reply.code(404).send({ error: "Pessoa não encontrada" });
    return reply.send({ person: row });
  });

  app.delete("/api/people/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    // FK ON DELETE SET NULL: cobranças vinculadas mantêm counterparty_name, só perdem o person_id.
    const { rowCount } = await query(`DELETE FROM public.people WHERE id=$1 AND user_id=$2`, [id.data, req.authUser!.id]);
    if (rowCount === 0) return reply.code(404).send({ error: "Pessoa não encontrada" });
    return reply.code(204).send();
  });
}
