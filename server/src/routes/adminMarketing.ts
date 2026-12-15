// Rotas administrativas do módulo de Marketing (Cupons + Influenciadores).
// Todas exigem papel admin (requireAdmin). Nunca expõem secrets. Escrita audita.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware";
import { query, one } from "../db";
import {
  createCoupon, updateCoupon, setCouponStatus, duplicateCoupon, deleteOrArchiveCoupon,
  couponMetrics, listCoupons, listRedemptions, effectiveStatus, normalizeCode,
  createInfluencer, updateInfluencer, influencerMetrics, suspectedAnomalies,
  type Period,
} from "../lib/marketing";

const isUnique = (e: unknown) => (e as { code?: string })?.code === "23505";
// Data pura (YYYY-MM-DD) ANCORADA ou datetime ISO com offset — sem aceitar lixo no fim.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateish = z.union([z.string().datetime({ offset: true }), z.string().regex(DATE_RE)]).nullable().optional();
const isValidDate = (s: unknown): s is string =>
  typeof s === "string" && (DATE_RE.test(s) || !Number.isNaN(Date.parse(s)) && /^\d{4}-\d{2}-\d{2}T/.test(s));

const couponBody = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  benefit_unit: z.enum(["day", "month"]),
  benefit_amount: z.number().int().positive().max(3650),
  new_users_only: z.boolean().optional(),
  activation_starts_at: dateish,
  activation_ends_at: dateish,
  usage_limit_total: z.number().int().positive().nullable().optional(),
  usage_limit_per_user: z.number().int().positive().max(1).optional(), // free_period: 1 (UNIQUE garante)
  influencer_id: z.string().uuid().nullable().optional(),
  internal_notes: z.string().max(2000).nullable().optional(),
  status: z.enum(["draft", "scheduled", "active", "paused"]).optional(),
});

const influencerBody = z.object({
  name: z.string().trim().min(1).max(120),
  public_name: z.string().max(120).nullable().optional(),
  handle: z.string().max(80).nullable().optional(),
  platform: z.enum(["instagram", "tiktok", "youtube", "whatsapp", "other"]).optional(),
  contact: z.string().max(200).nullable().optional(),
  status: z.enum(["active", "paused", "archived"]).optional(),
  partnership_start: dateish,
  partnership_end: dateish,
  notes: z.string().max(2000).nullable().optional(),
  commercial_model: z.enum(["none", "fixed", "cpa", "revshare", "hybrid"]).optional(),
  fixed_cost: z.number().nonnegative().nullable().optional(),
  cpa_amount: z.number().nonnegative().nullable().optional(),
  revshare_percent: z.number().min(0).max(100).nullable().optional(),
  commission_period: z.string().max(60).nullable().optional(),
});

// Só aceita from/to em formato de data válido; ignora lixo (evita 500 no cast do PG).
function parsePeriod(q: Record<string, unknown>): Period {
  return { from: isValidDate(q.from) ? q.from : null, to: isValidDate(q.to) ? q.to : null };
}

// Anti CSV-injection: neutraliza células que começam com =,+,-,@ (§66).
function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  if (/[",\n;]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function sendCsv(reply: FastifyReply, filename: string, header: string[], rows: unknown[][]): void {
  const body = [header.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n");
  reply.header("Content-Type", "text/csv; charset=utf-8");
  reply.header("Content-Disposition", `attachment; filename="${filename}"`);
  reply.send(body);
}

export async function adminMarketingRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAdmin);
  const actor = (req: { authUser?: { id: string } }) => req.authUser!.id;

  // ---------------------------------------------------------------- CUPONS
  app.get("/api/admin/coupons", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const out = await listCoupons({
      q: (q.q as string) || undefined, status: (q.status as string) || undefined,
      channel: (q.channel as string) || undefined, influencer_id: (q.influencer_id as string) || undefined,
      limit: q.limit ? Number(q.limit) : undefined, offset: q.offset ? Number(q.offset) : undefined,
    });
    // status efetivo (deriva de datas) para exibição.
    const rows = (out.rows as Record<string, unknown>[]).map((c) => ({ ...c, effective_status: effectiveStatus(c as never) }));
    return reply.send({ coupons: rows, total: out.total });
  });

  app.post("/api/admin/coupons", async (req, reply) => {
    const p = couponBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos", details: p.error.flatten() });
    if (p.data.influencer_id) {
      const inf = await one("SELECT 1 FROM public.influencers WHERE id=$1", [p.data.influencer_id]);
      if (!inf) return reply.code(400).send({ error: "Influenciador inexistente" });
    }
    try {
      const r = await createCoupon(p.data, actor(req));
      return reply.code(201).send({ id: r.id });
    } catch (e) {
      if (isUnique(e)) return reply.code(409).send({ error: "Já existe um cupom com esse código" });
      throw e;
    }
  });

  app.get("/api/admin/coupons/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = await one<Record<string, unknown>>(
      `SELECT c.*, i.name AS influencer_name, i.public_name AS influencer_public_name
         FROM public.coupons c LEFT JOIN public.influencers i ON i.id=c.influencer_id WHERE c.id=$1`, [id]);
    if (!c) return reply.code(404).send({ error: "Cupom não encontrado" });
    const metrics = await couponMetrics(id, parsePeriod(req.query as Record<string, unknown>));
    return reply.send({ coupon: { ...c, effective_status: effectiveStatus(c as never) }, metrics });
  });

  app.patch("/api/admin/coupons/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = couponBody.partial().safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos", details: p.error.flatten() });
    try {
      await updateCoupon(id, p.data, actor(req));
      return reply.send({ ok: true });
    } catch (e) {
      if ((e as Error).message === "coupon_not_found") return reply.code(404).send({ error: "Cupom não encontrado" });
      throw e;
    }
  });

  for (const action of ["pause", "resume", "revoke", "archive"] as const) {
    app.post(`/api/admin/coupons/:id/${action}`, async (req, reply) => {
      const { id } = req.params as { id: string };
      const reason = (req.body as { reason?: string } | undefined)?.reason;
      try { await setCouponStatus(id, action, actor(req), reason); return reply.send({ ok: true }); }
      catch (e) { if ((e as Error).message === "coupon_not_found") return reply.code(404).send({ error: "Cupom não encontrado" }); throw e; }
    });
  }

  app.post("/api/admin/coupons/:id/duplicate", async (req, reply) => {
    const { id } = req.params as { id: string };
    const code = normalizeCode((req.body as { code?: string })?.code ?? "");
    if (!code) return reply.code(400).send({ error: "Novo código é obrigatório" });
    try { const r = await duplicateCoupon(id, code, actor(req)); return reply.code(201).send({ id: r.id }); }
    catch (e) {
      if (isUnique(e)) return reply.code(409).send({ error: "Já existe um cupom com esse código" });
      if ((e as Error).message === "coupon_not_found") return reply.code(404).send({ error: "Cupom não encontrado" });
      throw e;
    }
  });

  app.delete("/api/admin/coupons/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const r = await deleteOrArchiveCoupon(id, actor(req));
    return reply.send({ ok: true, deleted: r.deleted, archived: !r.deleted });
  });

  app.get("/api/admin/coupons/:id/metrics", async (req, reply) => {
    const { id } = req.params as { id: string };
    return reply.send(await couponMetrics(id, parsePeriod(req.query as Record<string, unknown>)));
  });

  app.get("/api/admin/coupons/:id/redemptions", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as Record<string, unknown>;
    return reply.send(await listRedemptions(id, q.limit ? Number(q.limit) : 50, q.offset ? Number(q.offset) : 0));
  });

  app.get("/api/admin/coupons/:id/redemptions.csv", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { rows } = await listRedemptions(id, 5000, 0);
    sendCsv(reply, `redemptions-${id}.csv`,
      ["activated_at", "benefit_starts_at", "benefit_ends_at", "code", "channel", "trial_active", "converted"],
      (rows as Record<string, unknown>[]).map((r) => [
        r.activated_at, r.benefit_starts_at, r.benefit_ends_at, r.coupon_code_snapshot,
        r.channel_snapshot, r.trial_active, r.converted,
      ]));
  });

  // ---------------------------------------------------------------- INFLUENCIADORES
  app.get("/api/admin/influencers", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const params: unknown[] = []; const where: string[] = [];
    if (q.q) { params.push(`%${q.q}%`); where.push(`(name ILIKE $${params.length} OR handle ILIKE $${params.length})`); }
    if (q.status) { params.push(q.status); where.push(`status = $${params.length}`); }
    const wsql = where.length ? "WHERE " + where.join(" AND ") : "";
    const { rows } = await query(
      `SELECT i.id, i.name, i.public_name, i.handle, i.platform, i.status, i.commercial_model,
              (SELECT count(*)::int FROM public.coupons c WHERE c.influencer_id=i.id) AS coupons_count
         FROM public.influencers i ${wsql} ORDER BY i.created_at DESC LIMIT 200`, params);
    return reply.send({ influencers: rows });
  });

  app.post("/api/admin/influencers", async (req, reply) => {
    const p = influencerBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos", details: p.error.flatten() });
    const r = await createInfluencer(p.data, actor(req));
    return reply.code(201).send({ id: r.id });
  });

  app.get("/api/admin/influencers/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const inf = await one<Record<string, unknown>>("SELECT * FROM public.influencers WHERE id=$1", [id]);
    if (!inf) return reply.code(404).send({ error: "Influenciador não encontrado" });
    const metrics = await influencerMetrics(id, parsePeriod(req.query as Record<string, unknown>));
    const { rows: coupons } = await query(
      `SELECT id, code, name, status, benefit_unit, benefit_amount,
              (SELECT count(*)::int FROM public.coupon_redemptions r WHERE r.coupon_id=c.id) AS activations
         FROM public.coupons c WHERE c.influencer_id=$1 ORDER BY created_at DESC`, [id]);
    return reply.send({ influencer: inf, metrics, coupons });
  });

  app.patch("/api/admin/influencers/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = influencerBody.partial().safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos", details: p.error.flatten() });
    try { await updateInfluencer(id, p.data, actor(req)); return reply.send({ ok: true }); }
    catch (e) { if ((e as Error).message === "influencer_not_found") return reply.code(404).send({ error: "Influenciador não encontrado" }); throw e; }
  });

  app.delete("/api/admin/influencers/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    await updateInfluencer(id, { status: "archived" }, actor(req));
    return reply.send({ ok: true, archived: true });
  });

  app.get("/api/admin/influencers/:id/metrics", async (req, reply) => {
    const { id } = req.params as { id: string };
    return reply.send(await influencerMetrics(id, parsePeriod(req.query as Record<string, unknown>)));
  });

  // ---------------------------------------------------------------- OVERVIEW / COMPARAÇÃO
  app.get("/api/admin/marketing/overview", async (req, reply) => {
    const kpis = await one<Record<string, number>>(
      `SELECT
         (SELECT count(*)::int FROM public.coupons WHERE status='active') AS active_coupons,
         (SELECT count(*)::int FROM public.coupon_redemptions) AS total_redemptions,
         (SELECT count(*)::int FROM public.coupon_redemptions WHERE benefit_ends_at > now()) AS trials_active,
         (SELECT count(*)::int FROM public.influencers WHERE status='active') AS active_influencers`);
    const anomalies = await suspectedAnomalies();
    return reply.send({ kpis, anomalies });
  });

  app.get("/api/admin/marketing/influencers-comparison", async (_req, reply) => {
    const { rows } = await query("SELECT id FROM public.influencers WHERE status <> 'archived' ORDER BY created_at DESC");
    const out = [];
    for (const r of rows as { id: string }[]) {
      const m = await influencerMetrics(r.id);
      const inf = await one<{ name: string }>("SELECT name FROM public.influencers WHERE id=$1", [r.id]);
      out.push({ id: r.id, name: inf?.name, ...m });
    }
    return reply.send({ rows: out });
  });
}
