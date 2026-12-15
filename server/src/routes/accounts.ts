// API de CONTAS MANUAIS (paridade MF-007). CRUD + saldo por conta + consolidado +
// transferência entre contas próprias (não contamina consumo/receita) + arquivamento
// seguro (histórico preservado). Isolamento por usuário. SEM integração bancária.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one, withTransaction } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { sharedResourceIds, writeAuthSql } from "../lib/sharing";

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  institution: z.string().trim().max(80).optional(),
  type: z.enum(["checking", "savings", "wallet", "cash", "other"]).optional(),
  opening_balance: z.number().min(-1_000_000_000).max(1_000_000_000).optional(),
  color: z.string().trim().max(20).optional(),
});
const updateSchema = createSchema.partial();

const transferSchema = z.object({
  from_account_id: z.string().uuid(),
  to_account_id: z.string().uuid(),
  amount: z.number().positive().max(1_000_000_000),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  description: z.string().trim().max(200).optional(),
});

export async function accountRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  // Lista contas ATIVAS com saldo por conta (opening + net dos lançamentos vinculados)
  // + saldo consolidado. Saldo = opening_balance + Σincome − Σexpense (por account_id).
  app.get("/api/accounts", async (req, reply) => {
    const uid = req.authUser!.id;
    const shared = await sharedResourceIds(uid, "account"); // MF-012: contas compartilhadas comigo (só o registro; transações seguem privadas)
    const { rows } = await query<Record<string, unknown>>(
      `SELECT a.id, a.name, a.institution, a.type, a.opening_balance::float AS opening_balance,
              a.color, a.created_at,
              (a.opening_balance + COALESCE((
                 SELECT SUM(CASE WHEN t.type='income' THEN t.amount ELSE -t.amount END)
                   FROM public.transactions t
                  WHERE t.account_id = a.id AND t.user_id = a.user_id AND t.status <> 'planned'
               ),0))::float AS balance,
              (SELECT COUNT(*)::int FROM public.transactions t WHERE t.account_id = a.id) AS tx_count,
              (a.user_id = $1) AS is_owner,
              CASE WHEN a.user_id = $1 THEN 'owner'
                   ELSE (SELECT s.role FROM public.resource_shares s
                          WHERE s.resource_type='account' AND s.resource_id=a.id
                            AND s.member_user_id=$1 AND s.status='active') END AS role,
              CASE WHEN a.user_id = $1 THEN NULL ELSE op.full_name END AS owner_name
         FROM public.accounts a
         LEFT JOIN public.profiles op ON op.id = a.user_id
        WHERE (a.user_id = $1 OR a.id = ANY($2::uuid[])) AND a.archived_at IS NULL
        ORDER BY a.created_at ASC`, [uid, shared]);
    // Consolidado = só as MINHAS contas (não somo saldo de contas de terceiros).
    const consolidated = rows.filter((r) => r.is_owner).reduce((s, r) => s + Number(r.balance), 0);
    return reply.send({ accounts: rows, consolidated });
  });

  app.post("/api/accounts", async (req, reply) => {
    const p = createSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { name, institution, type, opening_balance, color } = p.data;
    const row = await one<{ id: string }>(
      `INSERT INTO public.accounts (user_id, name, institution, type, opening_balance, color)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, name, institution, type, opening_balance::float AS opening_balance, color, created_at`,
      [req.authUser!.id, name, institution ?? null, type ?? "checking", opening_balance ?? 0, color ?? "#64748b"]);
    await query(`INSERT INTO public.account_audit (account_id, user_id, action) VALUES ($1,$2,'create')`, [row!.id, req.authUser!.id]);
    return reply.code(201).send({ account: row });
  });

  app.patch("/api/accounts/:id", async (req, reply) => {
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
    params.push(id.data); const idIdx = params.length;
    params.push(req.authUser!.id); const meIdx = params.length;
    const row = await one(
      `UPDATE public.accounts SET ${sets.join(", ")}
        WHERE id=$${idIdx} AND archived_at IS NULL
          AND ${writeAuthSql("account", "user_id", `$${idIdx}`, `$${meIdx}`)}
        RETURNING id, name, institution, type, opening_balance::float AS opening_balance, color, created_at`, params);
    if (!row) return reply.code(404).send({ error: "Conta não encontrada" });
    await query(`INSERT INTO public.account_audit (account_id, user_id, action) VALUES ($1,$2,'update')`, [id.data, req.authUser!.id]);
    return reply.send({ account: row });
  });

  // ARQUIVAR (soft delete). Histórico preservado: os lançamentos mantêm account_id.
  app.delete("/api/accounts/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const linked = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM public.transactions WHERE account_id=$1 AND user_id=$2`, [id.data, req.authUser!.id]);
    const row = await one<{ id: string }>(
      `UPDATE public.accounts SET archived_at=now(), updated_at=now()
        WHERE id=$1 AND user_id=$2 AND archived_at IS NULL RETURNING id`, [id.data, req.authUser!.id]);
    if (!row) return reply.code(404).send({ error: "Conta não encontrada" });
    await query(`INSERT INTO public.account_audit (account_id, user_id, action, detail) VALUES ($1,$2,'archive',$3)`, [id.data, req.authUser!.id, `${linked!.n} lançamento(s) preservado(s)`]);
    return reply.send({ ok: true, archived: true, linked_transactions: linked!.n });
  });

  app.post("/api/accounts/:id/restore", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const row = await one<{ id: string }>(
      `UPDATE public.accounts SET archived_at=NULL, updated_at=now()
        WHERE id=$1 AND user_id=$2 AND archived_at IS NOT NULL RETURNING id`, [id.data, req.authUser!.id]);
    if (!row) return reply.code(404).send({ error: "Conta não encontrada ou não arquivada" });
    await query(`INSERT INTO public.account_audit (account_id, user_id, action) VALUES ($1,$2,'restore')`, [id.data, req.authUser!.id]);
    return reply.send({ ok: true, restored: true });
  });

  // TRANSFERÊNCIA entre contas próprias: 2 lançamentos (saída na origem, entrada no
  // destino), ambos movement_class='transfer' → NÃO contam como consumo/receita.
  app.post("/api/accounts/transfer", async (req, reply) => {
    const p = transferSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const uid = req.authUser!.id;
    const { from_account_id, to_account_id, amount, date, description } = p.data;
    if (from_account_id === to_account_id) return reply.code(400).send({ error: "As contas de origem e destino devem ser diferentes." });
    // valida posse das duas contas ativas
    const ok = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM public.accounts WHERE id = ANY($1::uuid[]) AND user_id=$2 AND archived_at IS NULL`, [[from_account_id, to_account_id], uid]);
    if ((ok?.n ?? 0) !== 2) return reply.code(404).send({ error: "Conta de origem ou destino não encontrada." });
    const txDate = date ?? new Date().toISOString().slice(0, 10);
    const desc = description?.trim() || "Transferência entre contas";
    await withTransaction(async (client) => {
      for (const [accId, type] of [[from_account_id, "expense"], [to_account_id, "income"]] as const) {
        await client.query(
          `INSERT INTO public.transactions
             (user_id, type, category, description, amount, transaction_date, source, account_id,
              occurred_at, occurred_time_precision, imported_at,
              movement_class, category_status, category_source, category_confidence)
           VALUES ($1,$2::public.transaction_type,'Transferência',$3,$4,$5::date,'transfer',$6,
                   $5::timestamptz,'date',now(),'transfer','confirmed','manual',1.0)`,
          [uid, type, desc, amount, txDate, accId]);
      }
    });
    return reply.code(201).send({ ok: true });
  });
}
