// E2E do módulo de marketing (cupons administráveis + influenciadores + atribuição).
// Usa DB isolada migrada (001→053). Verifica CRUD, limites, status, duplicação,
// atribuição IMUTÁVEL, métricas com números EXATOS (CPA/revshare/ROI) e regressão
// do CSA2MESES. Fonte de receita = payment_orders (não inventa receita).
import { query, one } from "../src/db";
import { redeemCoupon, validateCoupon } from "../src/lib/coupons";
import {
  createCoupon, updateCoupon, setCouponStatus, duplicateCoupon, deleteOrArchiveCoupon,
  couponMetrics, createInfluencer, updateInfluencer, influencerMetrics,
} from "../src/lib/marketing";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

let seq = 0;
async function mkUser(): Promise<string> {
  seq++;
  const id = `00000000-0000-0000-0000-${String(seq).padStart(12, "0")}`;
  await query("INSERT INTO public.users(id,email,password_hash) VALUES ($1,$2,'x') ON CONFLICT DO NOTHING", [id, `u${seq}@t.local`]);
  await query("INSERT INTO public.profiles(id,subscription_status,is_courtesy) VALUES ($1,'trial',false) ON CONFLICT (id) DO NOTHING", [id]);
  return id;
}
async function pay(userId: string, amount: number): Promise<void> {
  await query(
    `INSERT INTO public.payment_orders(user_id,amount,provider,payment_method,status,approved_at,idempotency_key)
     VALUES ($1,$2,'mercadopago','pix','approved', now() + interval '1 minute', $3)`,
    [userId, amount, "pay-" + userId + "-" + Math.round(amount * 100)]);
}

async function main() {
  const admin = await mkUser(); // ator das ações administrativas

  // ============================================ 1) INFLUENCIADOR + CUPOM + ATRIBUIÇÃO
  const maria = (await createInfluencer({ name: "Maria Silva", handle: "@maria", platform: "instagram",
    commercial_model: "cpa", cpa_amount: 10 }, admin)).id;
  const cMaria = (await createCoupon({ code: "maria2meses", name: "Maria 2 meses", benefit_unit: "month",
    benefit_amount: 2, influencer_id: maria }, admin)).id;
  const cc = await one<{ channel: string; influencer_id: string; code_normalized: string }>(
    "SELECT channel, influencer_id, code_normalized FROM public.coupons WHERE id=$1", [cMaria]);
  check(cc?.channel === "influencer" && cc?.influencer_id === maria, "cupom associado ao influenciador (channel=influencer)");
  check(cc?.code_normalized === "MARIA2MESES", "código normalizado (upper/trim)");

  // 5 usuários resgatam; 2 viram pagantes (R$99 cada)
  const users: string[] = [];
  for (let i = 0; i < 5; i++) { const u = await mkUser(); users.push(u); const r = await redeemCoupon(u, "MARIA2MESES"); check(r.ok, `resgate ${i + 1}/5 ok`); }
  await pay(users[0], 99); await pay(users[1], 99);

  // snapshot imutável de atribuição
  const snap = await one<{ influencer_id: string; iname: string; code: string; unit: string; amount: number }>(
    `SELECT influencer_id, influencer_name_snapshot iname, coupon_code_snapshot code, benefit_unit_snapshot unit, benefit_amount_snapshot amount
       FROM public.coupon_redemptions WHERE user_id=$1`, [users[0]]);
  check(snap?.influencer_id === maria && snap?.iname === "Maria Silva" && snap?.code === "MARIA2MESES"
    && snap?.unit === "month" && snap?.amount === 2, "redemption grava snapshot imutável (influencer/código/benefício)");

  // ============================================ 2) MÉTRICAS EXATAS (CPA/ROI)
  const mm = await influencerMetrics(maria);
  check(mm.unique_users === 5, `influencer: unique_users=5 (obtido ${mm.unique_users})`);
  check(mm.paid_conversions === 2, `influencer: paid_conversions=2 (obtido ${mm.paid_conversions})`);
  check(near(mm.gross_revenue, 198), `influencer: receita bruta=198 (obtido ${mm.gross_revenue})`);
  check(near(mm.net_revenue, 198) && mm.refunds === 0 && mm.chargebacks === 0, "influencer: net=198, refunds/chargebacks=0");
  check(mm.cost_model === "cpa" && near(mm.cost ?? -1, 20), `CPA: custo = 2×R$10 = 20 (obtido ${mm.cost})`);
  check(near(mm.result ?? -1, 178), `resultado = 198 - 20 = 178 (obtido ${mm.result})`);
  check(near(mm.roi ?? -1, 890), `ROI = 178/20*100 = 890% (obtido ${mm.roi})`);

  // revshare 30%: custo = 198*0.30 = 59.4 ; resultado = 138.6 ; roi = 233.33
  await updateInfluencer(maria, { commercial_model: "revshare", revshare_percent: 30 }, admin);
  const rs = await influencerMetrics(maria);
  check(near(rs.cost ?? -1, 59.4) && near(rs.result ?? -1, 138.6) && near(rs.roi ?? -1, 233.33), "revshare 30%: custo/result/ROI exatos");

  // modelo none → ROI N/A (custo null)
  await updateInfluencer(maria, { commercial_model: "none" }, admin);
  const nn = await influencerMetrics(maria);
  check(nn.cost === null && nn.roi === null, "modelo none → custo/ROI = N/A (não infinito)");

  // ============================================ 3) ATRIBUIÇÃO NÃO MUDA RETROATIVAMENTE
  await updateInfluencer(maria, { name: "Maria Nova" }, admin);
  const afterRename = await one<{ iname: string; influencer_id: string }>(
    "SELECT influencer_name_snapshot iname, influencer_id FROM public.coupon_redemptions WHERE user_id=$1", [users[0]]);
  check(afterRename?.iname === "Maria Silva", "renomear influenciador NÃO altera snapshot histórico");
  const joao = (await createInfluencer({ name: "João" }, admin)).id;
  await updateCoupon(cMaria, { influencer_id: joao }, admin);
  const afterReassign = await one<{ influencer_id: string }>(
    "SELECT influencer_id FROM public.coupon_redemptions WHERE user_id=$1", [users[0]]);
  check(afterReassign?.influencer_id === maria, "trocar influencer do cupom NÃO reatribui aquisições passadas");
  await updateCoupon(cMaria, { influencer_id: maria }, admin); // volta

  // ============================================ 4) LIMITE GLOBAL + CONCORRÊNCIA
  const cLim = (await createCoupon({ code: "LIMIT3", name: "limite 3", benefit_unit: "day", benefit_amount: 7,
    new_users_only: false, usage_limit_total: 3 }, admin)).id;
  let okCount = 0;
  for (let i = 0; i < 4; i++) { const u = await mkUser(); const r = await redeemCoupon(u, "LIMIT3"); if (r.ok) okCount++; else check(r.reason === "limit_reached", "4º resgate → limit_reached"); }
  check(okCount === 3, `limite global respeitado: 3 sucessos (obtido ${okCount})`);
  const nLim = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1", [cLim]);
  check(nLim?.n === 3, "exatamente 3 redemptions no cupom limitado");

  const cLim1 = (await createCoupon({ code: "LIMIT1", name: "limite 1", benefit_unit: "day", benefit_amount: 7,
    new_users_only: false, usage_limit_total: 1 }, admin)).id;
  const [ua, ub] = [await mkUser(), await mkUser()];
  const [ra, rb] = await Promise.all([redeemCoupon(ua, "LIMIT1"), redeemCoupon(ub, "LIMIT1")]);
  const conc = [ra, rb].filter((x) => x.ok).length;
  const nLim1 = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1", [cLim1]);
  check(conc === 1 && nLim1?.n === 1, `concorrência no limite: 1 sucesso/1 linha (obtido ok=${conc}, rows=${nLim1?.n})`);

  // NÃO empilhar períodos grátis: 2 cupons DIFERENTES (inclusive new_users_only=false)
  // do mesmo usuário → só 1 concede (Codex #3 + verificação: trava de benefício ativo).
  const cA = (await createCoupon({ code: "NEWA", name: "a", benefit_unit: "month", benefit_amount: 1, new_users_only: false }, admin)).id;
  const cB = (await createCoupon({ code: "NEWB", name: "b", benefit_unit: "month", benefit_amount: 1, new_users_only: false }, admin)).id;
  const uNew = await mkUser();
  const [xa, xb] = await Promise.all([redeemCoupon(uNew, "NEWA"), redeemCoupon(uNew, "NEWB")]);
  const okNew = [xa, xb].filter((x) => x.ok).length;
  const nNew = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE user_id=$1", [uNew]);
  check(okNew === 1 && nNew?.n === 1, `2 cupons (all-users) simultâneos → 1 concede/1 redemption (obtido ok=${okNew}, rows=${nNew?.n})`);
  // sequencial: com benefício ativo, o 2º cupom é bloqueado como already_active.
  const uSeq = await mkUser();
  const s1 = await redeemCoupon(uSeq, "NEWA");
  const s2 = await redeemCoupon(uSeq, "NEWB");
  check(s1.ok === true && s2.ok === false && s2.reason === "already_active", "benefício ativo bloqueia empilhar 2º cupom (already_active)");
  void cA; void cB;

  // benefício em DIAS
  const uDia = await mkUser(); await redeemCoupon(uDia, "LIMIT1"); // esse falha (limite), usa outro
  const cDias = (await createCoupon({ code: "SETE7", name: "7 dias", benefit_unit: "day", benefit_amount: 7, new_users_only: false }, admin)).id;
  const uu = await mkUser(); await redeemCoupon(uu, "SETE7");
  const dias = await one<{ ok: boolean }>(
    "SELECT (benefit_ends_at = benefit_starts_at + interval '7 days') ok FROM public.coupon_redemptions WHERE coupon_id=$1 AND user_id=$2", [cDias, uu]);
  check(!!dias?.ok, "benefício em dias: ends = starts + 7 dias");

  // ============================================ 5) STATUS: pause/resume/revoke
  const cSt = (await createCoupon({ code: "STATUS1", name: "st", benefit_unit: "month", benefit_amount: 1, new_users_only: false }, admin)).id;
  await setCouponStatus(cSt, "pause", admin);
  const vPause = await validateCoupon(await mkUser(), "STATUS1");
  check(vPause.valid === false && vPause.reason === "invalid", "cupom pausado → indisponível");
  await setCouponStatus(cSt, "resume", admin);
  const uResume = await mkUser(); const rResume = await redeemCoupon(uResume, "STATUS1");
  check(rResume.ok, "cupom retomado → resgatável");
  await setCouponStatus(cSt, "revoke", admin, "teste de revogação");
  const rRevoke = await redeemCoupon(await mkUser(), "STATUS1");
  check(rRevoke.ok === false, "cupom revogado → bloqueia novas ativações");
  const revInfo = await one<{ st: string; by: string; reason: string; courtesy: boolean }>(
    `SELECT c.status st, c.revoked_by by, c.revoke_reason reason,
            (SELECT is_courtesy FROM public.profiles WHERE id=$2) courtesy
       FROM public.coupons c WHERE c.id=$1`, [cSt, uResume]);
  check(revInfo?.st === "revoked" && revInfo?.by === admin && revInfo?.reason === "teste de revogação", "revoke registra status/quem/motivo");
  check(revInfo?.courtesy === true, "revogar NÃO remove benefício já concedido (cortesia mantida)");

  // ============================================ 6) DUPLICAR + EXCLUIR/ARQUIVAR
  const dup = await duplicateCoupon(cMaria, "MARIA3MESES", admin);
  const dupRow = await one<{ status: string; code: string; inf: string }>(
    "SELECT status, code, influencer_id inf FROM public.coupons WHERE id=$1", [dup.id]);
  const dupActs = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE coupon_id=$1", [dup.id]);
  check(dup.id !== cMaria && dupRow?.code === "MARIA3MESES" && dupRow?.status === "draft" && dupActs?.n === 0, "duplicar: novo id/código, status draft, 0 usos");

  const cUnused = (await createCoupon({ code: "NUNCAUSADO", name: "x", benefit_unit: "month", benefit_amount: 1 }, admin)).id;
  const delUnused = await deleteOrArchiveCoupon(cUnused, admin);
  const stillThere = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupons WHERE id=$1", [cUnused]);
  check(delUnused.deleted === true && stillThere?.n === 0, "excluir cupom sem uso → apagado fisicamente");
  const delUsed = await deleteOrArchiveCoupon(cMaria, admin);
  const archived = await one<{ status: string }>("SELECT status FROM public.coupons WHERE id=$1", [cMaria]);
  check(delUsed.deleted === false && archived?.status === "archived", "excluir cupom COM histórico → arquivado (preserva auditoria)");

  // ============================================ 7) MÉTRICAS DO CUPOM (denominador explícito)
  const cm = await couponMetrics(cLim);
  check(cm.activations === 3 && cm.conversion_denominator === 3 && cm.conversion_numerator === 0, "métricas do cupom: denominador=ativações, numerador=conversões pagas");
  check(cm.conversion_rate === 0, "conversão 0/3 = 0 (não NaN)");

  // ============================================ 8) AUDITORIA
  const aud = await one<{ n: number }>("SELECT count(*)::int n FROM public.marketing_audit WHERE entity_type='coupon' AND action IN ('create','revoke','archive','duplicate')");
  check((aud?.n ?? 0) >= 4, "auditoria administrativa registrada (create/revoke/archive/duplicate)");

  // ============================================ 8b) DTO orientado a dados (checkout sem hardcode)
  const cBod = (await createCoupon({ code: "BODAO", name: "1 mês grátis", benefit_unit: "month", benefit_amount: 1, new_users_only: false }, admin)).id;
  const vBod = await validateCoupon(await mkUser(), "bodao");
  check(vBod.valid === true && vBod.benefit_unit === "month" && vBod.benefit_amount === 1, "validate expõe benefit_unit=month/amount=1 (BODAO 1 mês)");
  const v7 = await validateCoupon(await mkUser(), "SETE7");
  check(v7.valid === true && v7.benefit_unit === "day" && v7.benefit_amount === 7, "validate expõe benefit_unit=day/amount=7 (cupom em dias)");
  void cBod;

  // ============================================ 9) REGRESSÃO CSA2MESES
  const t = await validateCoupon(await mkUser(), "csa2meses");
  check(t.valid === true && t.benefit_amount === 2 && t.benefit_unit === "month", "CSA2MESES intacto: 2 meses, novos usuários");
  const tSeed = await one<{ status: string; channel: string; ends: string }>(
    "SELECT status, channel, activation_ends_at::text ends FROM public.coupons WHERE code_normalized='CSA2MESES'");
  check(tSeed?.channel === "own" && tSeed?.ends.startsWith("2026-10-22 23:59:59.999999"), "CSA2MESES: campanha própria, deadline 22/10/2026 preservado");

  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — módulo de marketing (cupons + influenciadores)");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
