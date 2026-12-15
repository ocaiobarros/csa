// Lógica de cupom promocional (módulo de marketing). O benefício vem SEMPRE da
// configuração persistida do cupom — nunca do cliente. Timestamps em timestamptz
// (timezone de negócio já resolvido pelo Postgres em now()). Suporta período grátis
// configurável (dias/meses), status administrável, limite global/por usuário e
// atribuição a influenciador — sem hardcode de código específico.
import { query, one, withTransaction } from "../db";
import { logSystem } from "./syslog";
import { metrics } from "./metrics";

export function normalizeCode(code: string): string {
  return String(code ?? "").trim().toUpperCase();
}

export type CouponReason =
  | "invalid" | "not_started" | "expired" | "not_eligible" | "already_used" | "limit_reached" | "already_active";

export type BenefitUnit = "day" | "month";

interface CouponRow {
  id: string; code: string; name: string | null; description: string | null;
  benefit_type: string; benefit_unit: BenefitUnit; benefit_amount: number;
  status: string; new_users_only: boolean;
  usage_limit_total: number | null; usage_limit_per_user: number;
  channel: string; influencer_id: string | null;
  activation_starts_at: string | null; activation_ends_at: string | null;
}

export interface ValidateResult {
  valid: boolean;
  reason?: CouponReason;
  code?: string;
  description?: string | null;
  benefit_months?: number;          // compat retrocompatível (checkout antigo)
  benefit_unit?: BenefitUnit;
  benefit_amount?: number;
  preview_starts_at?: string;
  preview_ends_at?: string;
}

// Intervalo SQL do benefício a partir de unidade+quantidade (ex.: 2 → '2 months', 7 → '7 days').
function benefitIntervalSql(alias = "c"): string {
  return `(${alias}.benefit_amount || ' ' || ${alias}.benefit_unit || 's')::interval`;
}

/** Elegibilidade de "novo usuário": nunca pagou (sem payment_order aprovado) e
 *  não tem promoção/cortesia ativa. (Uso único é garantido pela UNIQUE no redeem.) */
async function isEligible(userId: string): Promise<boolean> {
  const row = await one<{ eligible: boolean }>(
    `SELECT (
       NOT EXISTS (SELECT 1 FROM public.payment_orders po WHERE po.user_id=$1 AND po.status='approved')
       AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=$1 AND p.subscription_status='active' AND p.is_courtesy)
     ) AS eligible`, [userId]);
  return !!row?.eligible;
}

async function alreadyRedeemed(couponId: string, userId: string): Promise<boolean> {
  const row = await one<{ n: number }>(
    "SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1 AND user_id=$2", [couponId, userId]);
  return (row?.n ?? 0) > 0;
}

/** Usuário já tem um benefício de cupom ATIVO (não expirado)? Impede EMPILHAR
 *  períodos grátis via cupons distintos (inclusive new_users_only=false). */
async function hasActiveBenefit(userId: string): Promise<boolean> {
  const row = await one<{ n: number }>(
    "SELECT count(*)::int n FROM public.coupon_redemptions WHERE user_id=$1 AND benefit_ends_at > now()", [userId]);
  return (row?.n ?? 0) > 0;
}

async function totalRedemptions(couponId: string): Promise<number> {
  const row = await one<{ n: number }>(
    "SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1", [couponId]);
  return row?.n ?? 0;
}

/** Motivo de indisponibilidade a partir do estado do cupom (autoridade = backend). */
function unavailableReason(c: CouponRow, now: Date): CouponReason | null {
  // Estados administrativos que bloqueiam uso.
  if (["draft", "paused", "revoked", "archived"].includes(c.status)) return "invalid";
  if (c.activation_starts_at && new Date(c.activation_starts_at) > now) return "not_started";
  if (c.activation_ends_at && new Date(c.activation_ends_at) < now) return "expired";
  if (c.status !== "active" && c.status !== "scheduled") return "invalid";
  return null;
}

/** Validação/preview — NÃO concede benefício. Recalcula tudo no servidor. */
export async function validateCoupon(userId: string, rawCode: string): Promise<ValidateResult> {
  metrics.counter("coupon_validation_total");
  const code = normalizeCode(rawCode);
  const c = await one<CouponRow & { now_ts: string; preview_ends: string }>(
    `SELECT c.*, now() AS now_ts, (now() + ${benefitIntervalSql("c")}) AS preview_ends
       FROM public.coupons c WHERE c.code_normalized = $1`, [code]);
  if (!c) return { valid: false, reason: "invalid" };
  const now = new Date(c.now_ts);
  const bad = unavailableReason(c, now);
  if (bad) return { valid: false, reason: bad };
  // already_used tem precedência sobre limit_reached/not_eligible (mesma ordem do redeem).
  if (await alreadyRedeemed(c.id, userId)) return { valid: false, reason: "already_used" };
  if (await hasActiveBenefit(userId)) return { valid: false, reason: "already_active" };
  if (c.usage_limit_total != null && (await totalRedemptions(c.id)) >= c.usage_limit_total)
    return { valid: false, reason: "limit_reached" };
  if (c.new_users_only && !(await isEligible(userId))) return { valid: false, reason: "not_eligible" };
  return {
    valid: true, code: c.code, description: c.description,
    benefit_unit: c.benefit_unit, benefit_amount: c.benefit_amount,
    benefit_months: c.benefit_unit === "month" ? c.benefit_amount : undefined,
    preview_starts_at: c.now_ts, preview_ends_at: c.preview_ends,
  };
}

export interface RedeemResult {
  ok: boolean;
  reason?: CouponReason;
  benefit_starts_at?: string;
  benefit_ends_at?: string;
  benefit_unit?: BenefitUnit;
  benefit_amount?: number;
  benefit_months?: number;          // compat
}

/** Resgate ATÔMICO e limite-seguro. Trava a linha do cupom (FOR UPDATE) para
 *  serializar resgates concorrentes do MESMO cupom (limite global exato); a
 *  UNIQUE(coupon_id,user_id) garante 1 resgate por usuário. Grátis: NÃO gera
 *  PIX/pagamento — ativa acesso via is_courtesy (receita não é afetada). Grava
 *  snapshot imutável da atribuição (código/campanha/influencer/benefício). */
export async function redeemCoupon(userId: string, rawCode: string): Promise<RedeemResult> {
  const code = normalizeCode(rawCode);
  try {
    const result = await withTransaction(async (client) => {
      // 0) Trava a linha do PERFIL → serializa resgates concorrentes do MESMO usuário
      //    (mesmo em cupons DIFERENTES). Impede que 2 resgates simultâneos concedam
      //    duas cortesias ao mesmo usuário antes de a elegibilidade "enxergar" a 1ª.
      await client.query("SELECT 1 FROM public.profiles WHERE id=$1 FOR UPDATE", [userId]);
      // 1) Trava a linha do cupom → concorrência do mesmo cupom serializa aqui.
      const cr = await client.query<CouponRow & { now_ts: string }>(
        `SELECT c.*, now() AS now_ts FROM public.coupons c WHERE c.code_normalized = $1 FOR UPDATE`, [code]);
      const c = cr.rows[0];
      if (!c) return { fail: "invalid" as CouponReason };
      const now = new Date(c.now_ts);
      const bad = unavailableReason(c, now);
      if (bad) return { fail: bad };
      // 1.5) Já resgatou ESTE cupom? (already_used tem precedência sobre elegibilidade).
      const dup = await client.query("SELECT 1 FROM public.coupon_redemptions WHERE coupon_id=$1 AND user_id=$2", [c.id, userId]);
      if (dup.rowCount) return { fail: "already_used" as CouponReason };
      // 1.6) Já tem benefício de cupom ATIVO? Impede empilhar períodos grátis via cupons
      //      distintos (fecha a corrida entre cupons diferentes, inclusive new_users_only=false).
      //      Sob o lock do profile, o 2º resgate concorrente enxerga o 1º já commitado.
      const act = await client.query("SELECT 1 FROM public.coupon_redemptions WHERE user_id=$1 AND benefit_ends_at > now() LIMIT 1", [userId]);
      if (act.rowCount) return { fail: "already_active" as CouponReason };
      // 2) Limite global (sob o lock, count é exato).
      if (c.usage_limit_total != null) {
        const used = await client.query<{ n: number }>(
          "SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1", [c.id]);
        if ((used.rows[0]?.n ?? 0) >= c.usage_limit_total) return { fail: "limit_reached" as CouponReason };
      }
      // 3) Elegibilidade (autoridade no backend).
      if (c.new_users_only) {
        const el = await client.query<{ ok: boolean }>(
          `SELECT (
             NOT EXISTS (SELECT 1 FROM public.payment_orders po WHERE po.user_id=$1 AND po.status='approved')
             AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=$1 AND p.subscription_status='active' AND p.is_courtesy)
           ) ok`, [userId]);
        if (!el.rows[0]?.ok) return { fail: "not_eligible" as CouponReason };
      }
      // 4) Insere o resgate com snapshot imutável de atribuição (1 por usuário via UNIQUE).
      const ins = await client.query<{ benefit_starts_at: string; benefit_ends_at: string }>(
        `INSERT INTO public.coupon_redemptions
           (coupon_id, user_id, benefit_starts_at, benefit_ends_at,
            influencer_id, coupon_code_snapshot, coupon_name_snapshot, influencer_name_snapshot,
            channel_snapshot, benefit_unit_snapshot, benefit_amount_snapshot)
         SELECT c.id, $1, now(), now() + ${benefitIntervalSql("c")},
                c.influencer_id, c.code, c.name, i.name, c.channel, c.benefit_unit, c.benefit_amount
           FROM public.coupons c LEFT JOIN public.influencers i ON i.id = c.influencer_id
          WHERE c.id = $2
         ON CONFLICT (coupon_id, user_id) DO NOTHING
         RETURNING benefit_starts_at, benefit_ends_at`,
        [userId, c.id]);
      if (ins.rowCount === 0) return { fail: "already_used" as CouponReason };
      const r = ins.rows[0];
      // 5) Ativa cortesia (grátis) até o fim do benefício. next_billing_date é DATE
      //    no fuso de negócio UTC-4 (sem off-by-one em ativações à noite).
      const upd = await client.query(
        `UPDATE public.profiles
            SET subscription_status='active', is_courtesy=true,
                next_billing_date = (($1::timestamptz) AT TIME ZONE '-04:00')::date
          WHERE id = $2`,
        [r.benefit_ends_at, userId]);
      if (upd.rowCount !== 1) throw new Error("profile_not_found");
      // 6) Cancela PIX pendente do usuário (não cobra depois da cortesia).
      await client.query(
        "UPDATE public.payment_orders SET status='cancelled' WHERE user_id=$1 AND status='pending'", [userId]);
      return { ok: r, benefit_unit: c.benefit_unit, benefit_amount: c.benefit_amount };
    });

    if ("fail" in result) {
      metrics.counter(result.fail === "already_used" ? "coupon_redemption_duplicate_total" : "coupon_redemption_failed_total");
      return { ok: false, reason: result.fail };
    }
    metrics.counter("coupon_redemption_total");
    await logSystem("coupon", "info", "Cupom resgatado", { code }, userId);
    return {
      ok: true, benefit_starts_at: result.ok.benefit_starts_at, benefit_ends_at: result.ok.benefit_ends_at,
      benefit_unit: result.benefit_unit, benefit_amount: result.benefit_amount,
      benefit_months: result.benefit_unit === "month" ? result.benefit_amount : undefined,
    };
  } catch (e) {
    metrics.counter("coupon_redemption_failed_total");
    await logSystem("coupon", "error", "Falha ao resgatar cupom", { error: (e as Error).message }, userId);
    return { ok: false };
  }
}
