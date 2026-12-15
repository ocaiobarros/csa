// API de CATEGORIAS (paridade MF-008). Gestão real: as categorias do usuário e suas
// palavras-chave alimentam a classificação automática. Escopado ao usuário.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { ensureDefaultCategories } from "../lib/categories";

const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  type: z.enum(["income", "expense"]).optional(),
  color: z.string().trim().max(20).optional(),
  keywords: z.array(z.string().trim().max(40)).max(40).optional(),
});
const updateSchema = createSchema.partial();

export async function categoryRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  app.get("/api/categories", async (req, reply) => {
    await ensureDefaultCategories(req.authUser!.id); // semeia padrão na 1ª vez
    const { rows } = await query(
      `SELECT c.id, c.name, c.type, c.color, c.keywords, c.is_default,
              (SELECT COUNT(*)::int FROM public.transactions t WHERE t.user_id=c.user_id AND t.category=c.name) AS usage_count
         FROM public.categories c WHERE c.user_id=$1 ORDER BY c.type, c.name`, [req.authUser!.id]);
    return reply.send({ categories: rows });
  });

  app.post("/api/categories", async (req, reply) => {
    const p = createSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { name, type, color, keywords } = p.data;
    try {
      const row = await one(
        `INSERT INTO public.categories (user_id, name, type, color, keywords, is_default)
         VALUES ($1,$2,$3,$4,$5,false)
         RETURNING id, name, type, color, keywords, is_default`,
        [req.authUser!.id, name, type ?? "expense", color ?? "#64748b", keywords ?? []]);
      return reply.code(201).send({ category: row });
    } catch (e) {
      const code = (e as { code?: string }).code;
      const msg = (e as Error).message ?? "";
      if (code === "23505" || /duplicate key|unique/i.test(msg)) return reply.code(409).send({ error: "Já existe uma categoria com esse nome." });
      throw e;
    }
  });

  app.patch("/api/categories/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const p = updateSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const fields = p.data as Record<string, unknown>;
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });
    // Nome antigo (para casatar rename no orçamento, que guarda o nome).
    const before = await one<{ name: string }>("SELECT name FROM public.categories WHERE id=$1 AND user_id=$2", [id.data, req.authUser!.id]);
    const sets: string[] = [], params: unknown[] = [];
    for (const k of keys) { params.push(fields[k]); sets.push(`${k}=$${params.length}`); }
    sets.push("updated_at=now()");
    params.push(id.data, req.authUser!.id);
    const row = await one<{ id: string; name: string }>(
      `UPDATE public.categories SET ${sets.join(", ")}
        WHERE id=$${params.length - 1} AND user_id=$${params.length}
        RETURNING id, name, type, color, keywords, is_default`, params);
    if (!row) return reply.code(404).send({ error: "Categoria não encontrada" });
    // Renomeou → acompanha o orçamento vinculado (o gasto casa por nome de categoria).
    if (before && row.name && before.name !== row.name) {
      await query("UPDATE public.budgets SET category=$1 WHERE user_id=$2 AND category=$3", [row.name, req.authUser!.id, before.name]);
    }
    return reply.send({ category: row });
  });

  // Exclui categoria PERSONALIZADA (padrão do sistema não pode ser removida).
  app.delete("/api/categories/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const cat = await one<{ is_default: boolean; name: string }>("SELECT is_default, name FROM public.categories WHERE id=$1 AND user_id=$2", [id.data, req.authUser!.id]);
    if (!cat) return reply.code(404).send({ error: "Categoria não encontrada" });
    if (cat.is_default) return reply.code(409).send({ error: "Categoria padrão não pode ser removida (só personalizadas)." });
    await query("DELETE FROM public.categories WHERE id=$1 AND user_id=$2", [id.data, req.authUser!.id]);
    // Remove a meta de orçamento órfã dessa categoria (se houver).
    await query("DELETE FROM public.budgets WHERE user_id=$1 AND category=$2", [req.authUser!.id, cat.name]);
    return reply.code(204).send();
  });
}
