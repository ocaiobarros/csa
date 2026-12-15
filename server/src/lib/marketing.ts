// Módulo de marketing (admin): CRUD de cupons/influenciadores, atribuição e
// MÉTRICAS COMERCIAIS. Regras financeiras explícitas e conservadoras:
//   • REDEMPTION  = usou o cupom (linha em coupon_redemptions).
//   • ATRIBUIÇÃO  = cada usuário é atribuído a UM cupom (evita double-count): o do
//                   seu resgate mais ANTIGO — DISTINCT ON (user_id) ORDER BY
//                   activated_at, created_at, id (desempate DETERMINÍSTICO).
//   • COORTE      = usuários atribuídos ao cupom/influencer, opcionalmente filtrados
//                   pela DATA DE AQUISIÇÃO (period). Todas as métricas saem da MESMA
//                   coorte → numerador ⊆ denominador, taxa nunca > 100%.
//   • CONVERSÃO PAGA = usuário da coorte com pagamento mercadopago 'approved' e
//                   approved_at >= activated_at (pagou DEPOIS de adquirir).
//   • RECEITA      = SUM(amount) desses pagamentos 'approved' (fonte de verdade =
//                   payment_orders). net = bruto realizado (só 'approved'); refunds/
//                   chargebacks são EXPOSTOS à parte (ordens reembolsadas/estornadas
//                   já NÃO entram no bruto — não subtrair de novo). LIFETIME da coorte.
//   • CUSTO/ROI   = lifetime sob os termos comerciais ATUAIS (proporcionalização por
//                   competência = melhoria futura). ROI só se custo>0 (senão N/A).
import { query, one, withTransaction } from "../db";

type Client = { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }> };

export function normalizeCode(code: string): string { return String(code ?? "").trim().toUpperCase(); }

// ----------------------------------------------------------------- Auditoria
export async function auditMarketing(
  db: Client, entityType: "coupon" | "influencer", entityId: string, action: string,
  actor: string | null, before: unknown, after: unknown, reason?: string,
): Promise<void> {
  await db.query(
    `INSERT INTO public.marketing_audit (entity_type, entity_id, action, actor, before, after, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [entityType, entityId, action, actor, before ? JSON.stringify(before) : null,
     after ? JSON.stringify(after) : null, reason ?? null],
  );
}

// ----------------------------------------------------------------- Período
export interface Period { from?: string | null; to?: string | null }
function periodClause(col: string, p: Period, params: unknown[]): string {
  const parts: string[] = [];
  if (p.from) { params.push(p.from); parts.push(`${col} >= $${params.length}`); }
  if (p.to)   { params.push(p.to);   parts.push(`${col} <= $${params.length}`); }
  return parts.length ? " AND " + parts.join(" AND ") : "";
}

// Status "efetivo" derivado de datas (não confia só no estado salvo).
export function effectiveStatus(row: {
  status: string; activation_starts_at: string | null; activation_ends_at: string | null;
}, now = new Date()): string {
  if (["draft", "paused", "revoked", "archived"].includes(row.status)) return row.status;
  if (row.activation_ends_at && new Date(row.activation_ends_at) < now) return "expired";
  if (row.activation_starts_at && new Date(row.activation_starts_at) > now) return "scheduled";
  return "active";
}

// ----------------------------------------------------------------- CUPONS: CRUD
export interface CouponInput {
  code: string; name: string; description?: string | null;
  benefit_unit: "day" | "month"; benefit_amount: number;
  new_users_only?: boolean;
  activation_starts_at?: string | null; activation_ends_at?: string | null;
  usage_limit_total?: number | null; usage_limit_per_user?: number;
  influencer_id?: string | null; internal_notes?: string | null;
  status?: string;
}

export async function createCoupon(input: CouponInput, actor: string): Promise<{ id: string }> {
  const code = normalizeCode(input.code);
  const channel = input.influencer_id ? "influencer" : "own";
  return withTransaction(async (c) => {
    const r = await c.query(
      `INSERT INTO public.coupons
         (code, code_normalized, name, description, benefit_type, benefit_unit, benefit_amount,
          benefit_months, new_users_only, activation_starts_at, activation_ends_at,
          usage_limit_total, usage_limit_per_user, influencer_id, channel, internal_notes,
          status, active, created_by, updated_by)
       VALUES ($1,$1,$2,$3,'free_period',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)
       RETURNING id`,
      [code, input.name, input.description ?? null, input.benefit_unit, input.benefit_amount,
       input.benefit_unit === "month" ? input.benefit_amount : null,
       input.new_users_only ?? true, input.activation_starts_at ?? null, input.activation_ends_at ?? null,
       input.usage_limit_total ?? null, input.usage_limit_per_user ?? 1,
       input.influencer_id ?? null, channel, input.internal_notes ?? null,
       input.status ?? "active", (input.status ?? "active") === "active", actor]);
    const id = r.rows[0].id as string;
    await auditMarketing(c, "coupon", id, "create", actor, null, { ...input, code });
    return { id };
  });
}

const EDITABLE = new Set([
  "name", "description", "benefit_unit", "benefit_amount", "new_users_only",
  "activation_starts_at", "activation_ends_at", "usage_limit_total", "usage_limit_per_user",
  "influencer_id", "internal_notes", "status",
]);

export async function updateCoupon(id: string, patch: Record<string, unknown>, actor: string): Promise<void> {
  await withTransaction(async (c) => {
    const beforeR = await c.query("SELECT * FROM public.coupons WHERE id=$1 FOR UPDATE", [id]);
    const before = beforeR.rows[0];
    if (!before) throw new Error("coupon_not_found");
    const sets: string[] = []; const params: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!EDITABLE.has(k)) continue;
      params.push(v); sets.push(`${k} = $${params.length}`);
    }
    if ("influencer_id" in patch) { params.push(patch.influencer_id ? "influencer" : "own"); sets.push(`channel = $${params.length}`); }
    if ("benefit_amount" in patch || "benefit_unit" in patch) {
      const unit = (patch.benefit_unit ?? before.benefit_unit) as string;
      const amt = (patch.benefit_amount ?? before.benefit_amount) as number;
      params.push(unit === "month" ? amt : null); sets.push(`benefit_months = $${params.length}`);
    }
    if ("status" in patch) { params.push(patch.status === "active"); sets.push(`active = $${params.length}`); }
    if (!sets.length) return;
    params.push(actor); sets.push(`updated_by = $${params.length}`);
    params.push(id);
    const upd = await c.query(`UPDATE public.coupons SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length} RETURNING *`, params);
    await auditMarketing(c, "coupon", id, "update", actor, before, upd.rows[0]);
  });
}

/** Pausar / retomar / revogar / arquivar — transição de status atômica + auditada.
 *  Revogar registra quem/quando/motivo; NÃO remove benefícios já concedidos. */
export async function setCouponStatus(
  id: string, action: "pause" | "resume" | "revoke" | "archive", actor: string, reason?: string,
): Promise<void> {
  const status = { pause: "paused", resume: "active", revoke: "revoked", archive: "archived" }[action];
  await withTransaction(async (c) => {
    const beforeR = await c.query("SELECT * FROM public.coupons WHERE id=$1 FOR UPDATE", [id]);
    const before = beforeR.rows[0];
    if (!before) throw new Error("coupon_not_found");
    const params: unknown[] = [status, status === "active", actor];
    const sets = ["status = $1", "active = $2", "updated_at = now()", "updated_by = $3"];
    if (action === "revoke") { params.push(reason ?? null); sets.push("revoked_at = now()", "revoked_by = $3", `revoke_reason = $${params.length}`); }
    if (action === "archive") sets.push("archived_at = now()");
    params.push(id);
    const upd = await c.query(`UPDATE public.coupons SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    await auditMarketing(c, "coupon", id, action, actor, before, upd.rows[0], reason);
  });
}

/** Duplicar: copia regras, exige novo código, zera datas/uso (status draft). */
export async function duplicateCoupon(id: string, newCode: string, actor: string): Promise<{ id: string }> {
  const src = await one<CouponInput & { influencer_id: string | null }>(
    `SELECT name, description, benefit_unit, benefit_amount, new_users_only,
            usage_limit_total, usage_limit_per_user, influencer_id, internal_notes
       FROM public.coupons WHERE id=$1`, [id]);
  if (!src) throw new Error("coupon_not_found");
  const created = await createCoupon({ ...src, code: newCode, status: "draft", activation_starts_at: null, activation_ends_at: null }, actor);
  await auditMarketing({ query }, "coupon", created.id, "duplicate", actor, { from: id }, { code: normalizeCode(newCode) });
  return created;
}

/** Exclusão segura: sem redemptions → apaga; com histórico → arquiva (preserva auditoria). */
export async function deleteOrArchiveCoupon(id: string, actor: string): Promise<{ deleted: boolean }> {
  return withTransaction(async (c) => {
    const beforeR = await c.query("SELECT * FROM public.coupons WHERE id=$1 FOR UPDATE", [id]);
    const before = beforeR.rows[0];
    if (!before) throw new Error("coupon_not_found");
    const used = await c.query("SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1", [id]);
    if (((used.rows[0]?.n as number) ?? 0) > 0) {
      await c.query(`UPDATE public.coupons SET status='archived', active=false, archived_at=now(), updated_by=$1, updated_at=now() WHERE id=$2`, [actor, id]);
      await auditMarketing(c, "coupon", id, "archive", actor, before, { status: "archived" }, "delete solicitado com histórico");
      return { deleted: false };
    }
    await c.query("DELETE FROM public.coupons WHERE id=$1", [id]);
    await auditMarketing(c, "coupon", id, "delete", actor, before, null);
    return { deleted: true };
  });
}

// ----------------------------------------------------------------- INFLUENCERS: CRUD
export interface InfluencerInput {
  name: string; public_name?: string | null; handle?: string | null;
  platform?: string; contact?: string | null; status?: string;
  partnership_start?: string | null; partnership_end?: string | null; notes?: string | null;
  commercial_model?: string; fixed_cost?: number | null; cpa_amount?: number | null;
  revshare_percent?: number | null; commission_period?: string | null;
}
const INF_EDITABLE = new Set([
  "name", "public_name", "handle", "platform", "contact", "status",
  "partnership_start", "partnership_end", "notes", "commercial_model",
  "fixed_cost", "cpa_amount", "revshare_percent", "commission_period",
]);

export async function createInfluencer(input: InfluencerInput, actor: string): Promise<{ id: string }> {
  return withTransaction(async (c) => {
    const r = await c.query(
      `INSERT INTO public.influencers
         (name, public_name, handle, platform, contact, status, partnership_start, partnership_end,
          notes, commercial_model, fixed_cost, cpa_amount, revshare_percent, commission_period,
          created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
      [input.name, input.public_name ?? null, input.handle ?? null, input.platform ?? "instagram",
       input.contact ?? null, input.status ?? "active", input.partnership_start ?? null,
       input.partnership_end ?? null, input.notes ?? null, input.commercial_model ?? "none",
       input.fixed_cost ?? null, input.cpa_amount ?? null, input.revshare_percent ?? null,
       input.commission_period ?? null, actor]);
    const id = r.rows[0].id as string;
    await auditMarketing(c, "influencer", id, "create", actor, null, input);
    return { id };
  });
}

export async function updateInfluencer(id: string, patch: Record<string, unknown>, actor: string): Promise<void> {
  await withTransaction(async (c) => {
    const beforeR = await c.query("SELECT * FROM public.influencers WHERE id=$1 FOR UPDATE", [id]);
    const before = beforeR.rows[0];
    if (!before) throw new Error("influencer_not_found");
    const sets: string[] = []; const params: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!INF_EDITABLE.has(k)) continue;
      params.push(v); sets.push(`${k} = $${params.length}`);
    }
    if (!sets.length) return;
    params.push(actor); sets.push(`updated_by = $${params.length}`);
    if ("status" in patch && patch.status === "archived") sets.push("archived_at = now()");
    params.push(id);
    const upd = await c.query(`UPDATE public.influencers SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length} RETURNING *`, params);
    await auditMarketing(c, "influencer", id, "update", actor, before, upd.rows[0]);
  });
}

// ----------------------------------------------------------------- MÉTRICAS
// Aquisição = resgate mais antigo por usuário, com DESEMPATE determinístico.
const ACQ_CTE = `
  acq AS (
    SELECT DISTINCT ON (r.user_id) r.user_id, r.coupon_id, r.influencer_id,
           r.activated_at, r.benefit_ends_at
      FROM public.coupon_redemptions r
     ORDER BY r.user_id, r.activated_at ASC, r.created_at ASC, r.id ASC
  )`;

export interface CohortMetrics {
  unique_users: number;
  trials_active: number; trials_ended: number;
  paid_conversions: number; conversion_rate: number | null;
  gross_revenue: number; refunds: number; chargebacks: number; net_revenue: number;
  conversion_numerator: number; conversion_denominator: number;
}

// Métrica de coorte genérica (por coupon_id OU influencer_id), filtrada por período de aquisição.
async function cohortMetrics(filterCol: "coupon_id" | "influencer_id", id: string, period: Period): Promise<CohortMetrics> {
  const params: unknown[] = [id];
  const per = periodClause("a.activated_at", period, params);
  const row = await one<Record<string, number>>(
    `WITH ${ACQ_CTE},
     cohort AS (
       SELECT a.user_id, a.activated_at, a.benefit_ends_at,
         EXISTS (SELECT 1 FROM public.payment_orders po WHERE po.user_id=a.user_id
                  AND po.provider='mercadopago' AND po.status='approved' AND po.approved_at >= a.activated_at) AS paid,
         COALESCE((SELECT sum(amount) FROM public.payment_orders po WHERE po.user_id=a.user_id
                    AND po.provider='mercadopago' AND po.status='approved' AND po.approved_at >= a.activated_at),0) AS gross,
         COALESCE((SELECT sum(amount) FROM public.payment_orders po WHERE po.user_id=a.user_id
                    AND po.provider='mercadopago' AND po.status='refunded'),0) AS refunds,
         COALESCE((SELECT sum(amount) FROM public.payment_orders po WHERE po.user_id=a.user_id
                    AND po.provider='mercadopago' AND po.status='chargeback'),0) AS charge
         FROM acq a WHERE a.${filterCol} = $1 ${per}
     )
     SELECT count(*)::int AS unique_users,
            count(*) FILTER (WHERE benefit_ends_at >  now())::int AS trials_active,
            count(*) FILTER (WHERE benefit_ends_at <= now())::int AS trials_ended,
            count(*) FILTER (WHERE paid)::int AS paid_conversions,
            COALESCE(sum(gross),0)::float AS gross_revenue,
            COALESCE(sum(refunds),0)::float AS refunds,
            COALESCE(sum(charge),0)::float AS chargebacks
       FROM cohort`, params);
  const unique = row?.unique_users ?? 0;
  const paid = row?.paid_conversions ?? 0;
  const gross = row?.gross_revenue ?? 0;
  return {
    unique_users: unique, trials_active: row?.trials_active ?? 0, trials_ended: row?.trials_ended ?? 0,
    paid_conversions: paid, conversion_rate: unique > 0 ? paid / unique : null,
    // net = bruto realizado (só 'approved'); refunds/chargebacks são informativos (não subtraídos de novo).
    gross_revenue: gross, refunds: row?.refunds ?? 0, chargebacks: row?.chargebacks ?? 0, net_revenue: gross,
    conversion_numerator: paid, conversion_denominator: unique,
  };
}

export interface CouponMetrics extends CohortMetrics {
  activations: number; activations_today: number; activations_7d: number; activations_30d: number;
}

export async function couponMetrics(couponId: string, period: Period = {}): Promise<CouponMetrics> {
  const cohort = await cohortMetrics("coupon_id", couponId, period);
  // Janelas recentes (independentes do filtro de período) — dia no fuso de negócio UTC-4.
  const w = await one<Record<string, number>>(
    `SELECT count(*)::int AS activations,
            count(*) FILTER (WHERE (r.activated_at AT TIME ZONE '-04:00')::date = (now() AT TIME ZONE '-04:00')::date)::int AS activations_today,
            count(*) FILTER (WHERE r.activated_at >= now() - interval '7 days')::int AS activations_7d,
            count(*) FILTER (WHERE r.activated_at >= now() - interval '30 days')::int AS activations_30d
       FROM public.coupon_redemptions r WHERE r.coupon_id=$1`, [couponId]);
  return {
    ...cohort,
    activations: w?.activations ?? 0, activations_today: w?.activations_today ?? 0,
    activations_7d: w?.activations_7d ?? 0, activations_30d: w?.activations_30d ?? 0,
  };
}

export interface InfluencerMetrics extends CohortMetrics {
  cost: number | null; result: number | null; roi: number | null; cost_model: string;
  activations: number;
}

export async function influencerMetrics(influencerId: string, period: Period = {}): Promise<InfluencerMetrics> {
  const cohort = await cohortMetrics("influencer_id", influencerId, period);
  const act = await one<{ activations: number }>(
    "SELECT count(*)::int AS activations FROM public.coupon_redemptions WHERE influencer_id=$1", [influencerId]);
  const inf = await one<{ commercial_model: string; fixed_cost: number | null; cpa_amount: number | null; revshare_percent: number | null }>(
    "SELECT commercial_model, fixed_cost, cpa_amount, revshare_percent FROM public.influencers WHERE id=$1", [influencerId]);
  const net = cohort.net_revenue, paid = cohort.paid_conversions;
  // Custo por modelo (§31). CPA conta CONVERSÕES PAGAS (não cupom digitado). Lifetime sob termos atuais.
  const m = inf?.commercial_model ?? "none";
  let cost: number | null = null;
  if (m === "fixed") cost = inf?.fixed_cost ?? 0;
  else if (m === "cpa") cost = (inf?.cpa_amount ?? 0) * paid;
  else if (m === "revshare") cost = net * ((inf?.revshare_percent ?? 0) / 100);
  else if (m === "hybrid") cost = (inf?.fixed_cost ?? 0) + (inf?.cpa_amount ?? 0) * paid + net * ((inf?.revshare_percent ?? 0) / 100);
  const result = cost != null ? net - cost : null;
  const roi = cost != null && cost > 0 ? (result! / cost) * 100 : null;
  return { ...cohort, cost, result, roi, cost_model: m, activations: act?.activations ?? 0 };
}

// ----------------------------------------------------------------- Listagens
export interface ListFilters {
  q?: string; status?: string; channel?: string; influencer_id?: string;
  limit?: number; offset?: number;
}

export async function listCoupons(f: ListFilters = {}): Promise<{ rows: unknown[]; total: number }> {
  const params: unknown[] = []; const where: string[] = [];
  if (f.q) { params.push(`%${f.q}%`); where.push(`(c.code ILIKE $${params.length} OR c.name ILIKE $${params.length})`); }
  if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`); }
  if (f.channel) { params.push(f.channel); where.push(`c.channel = $${params.length}`); }
  if (f.influencer_id) { params.push(f.influencer_id); where.push(`c.influencer_id = $${params.length}`); }
  const wsql = where.length ? "WHERE " + where.join(" AND ") : "";
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const offset = Math.max(f.offset ?? 0, 0);
  const totalRow = await one<{ n: number }>(`SELECT count(*)::int n FROM public.coupons c ${wsql}`, params);
  params.push(limit); const lp = params.length; params.push(offset); const op = params.length;
  const rows = await query(
    `SELECT c.id, c.code, c.name, c.status, c.channel, c.benefit_unit, c.benefit_amount,
            c.new_users_only, c.activation_starts_at, c.activation_ends_at,
            c.usage_limit_total, c.usage_limit_per_user, c.influencer_id,
            i.name AS influencer_name,
            (SELECT count(*)::int FROM public.coupon_redemptions r WHERE r.coupon_id=c.id) AS activations
       FROM public.coupons c LEFT JOIN public.influencers i ON i.id=c.influencer_id
       ${wsql} ORDER BY c.created_at DESC LIMIT $${lp} OFFSET $${op}`, params);
  return { rows: rows.rows, total: totalRow?.n ?? 0 };
}

export async function listRedemptions(couponId: string, limit = 50, offset = 0): Promise<{ rows: unknown[]; total: number }> {
  const l = Math.min(Math.max(limit, 1), 5000), o = Math.max(offset, 0);
  const total = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1", [couponId]);
  const rows = await query(
    `SELECT r.id, r.user_id, r.activated_at, r.benefit_starts_at, r.benefit_ends_at,
            r.coupon_code_snapshot, r.channel_snapshot, r.benefit_unit_snapshot, r.benefit_amount_snapshot,
            (r.benefit_ends_at > now()) AS trial_active,
            EXISTS (SELECT 1 FROM public.payment_orders po WHERE po.user_id=r.user_id
                     AND po.provider='mercadopago' AND po.status='approved' AND po.approved_at >= r.activated_at) AS converted
       FROM public.coupon_redemptions r WHERE r.coupon_id=$1
       ORDER BY r.activated_at DESC LIMIT $2 OFFSET $3`, [couponId, l, o]);
  return { rows: rows.rows, total: total?.n ?? 0 };
}

// Fraude básica (§43): sinaliza para revisão, NÃO bloqueia. Picos por dia (fuso UTC-4).
export async function suspectedAnomalies(): Promise<unknown[]> {
  const { rows } = await query(
    `SELECT coupon_id, coupon_code_snapshot AS code, (activated_at AT TIME ZONE '-04:00')::date AS dia, count(*)::int AS n
       FROM public.coupon_redemptions
      GROUP BY coupon_id, coupon_code_snapshot, (activated_at AT TIME ZONE '-04:00')::date
     HAVING count(*) >= 50
     ORDER BY n DESC LIMIT 20`);
  return rows;
}
