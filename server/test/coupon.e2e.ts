// E2E da campanha de cupom CSA2MESES (feature comercial). Cobre: boundaries de
// data, cálculo de 2 meses, elegibilidade (novo usuário), duplicação, concorrência,
// e PIX bypass (resgate NÃO cria payment_order). Requer DATABASE_URL de DB isolada migrada.
import { query, one } from "../src/db";
import { validateCoupon, redeemCoupon } from "../src/lib/coupons";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

async function mkUser(id: string, email: string, opts: { paid?: boolean } = {}) {
  await query("DELETE FROM public.coupon_redemptions WHERE user_id=$1", [id]).catch(() => {});
  await query("DELETE FROM public.payment_orders WHERE user_id=$1", [id]).catch(() => {});
  await query("DELETE FROM public.profiles WHERE id=$1", [id]);
  await query("DELETE FROM public.users WHERE id=$1", [id]);
  await query("INSERT INTO public.users(id,email,password_hash) VALUES ($1,$2,'x')", [id, email]);
  await query("INSERT INTO public.profiles(id,subscription_status,is_courtesy) VALUES ($1,'trial',false)", [id]);
  if (opts.paid) {
    await query(`INSERT INTO public.payment_orders(user_id,amount,provider,payment_method,status,approved_at,idempotency_key)
                 VALUES ($1,9.99,'mercadopago','pix','approved',now(),$2)`, [id, "paid-" + id]);
  }
}
async function cleanup(id: string) {
  await query("DELETE FROM public.coupon_redemptions WHERE user_id=$1", [id]).catch(() => {});
  await query("DELETE FROM public.payment_orders WHERE user_id=$1", [id]).catch(() => {});
  await query("DELETE FROM public.profiles WHERE id=$1", [id]);
  await query("DELETE FROM public.users WHERE id=$1", [id]);
}

async function main() {
  // 0) deadline armazenado = 22/10/2026 23:59:59.999 em UTC-4 (= 2026-10-23 03:59:59.999999 UTC)
  const dl = await one<{ ok: boolean }>(
    "SELECT (activation_ends_at = '2026-10-23 03:59:59.999999+00'::timestamptz) AS ok FROM public.coupons WHERE code_normalized='CSA2MESES'");
  check(!!dl?.ok, "deadline da campanha = 22/10/2026 23:59:59.999 UTC-4 (§17/§18)");

  // 1) normalização case-insensitive + trim
  const A = "00000000-0000-0000-0000-0000000000e1";
  await mkUser(A, "novo@t.com");
  for (const variant of ["CSA2MESES", "csa2meses", "  Csa2Meses  "]) {
    const v = await validateCoupon(A, variant);
    check(v.valid === true, `variante ${JSON.stringify(variant)} → válido (case-insensitive/trim)`);
  }

  // 2) preview de 2 meses (não concede)
  const v = await validateCoupon(A, "CSA2MESES");
  check(v.benefit_months === 2, "preview benefit_months = 2");
  const noRedeemYet = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE user_id=$1", [A]);
  check((noRedeemYet?.n ?? 0) === 0, "validate NÃO cria redemption (§28)");

  // 3) resgate: ativa, is_courtesy, sem PIX, free_until = activated + 2 meses
  const r = await redeemCoupon(A, "csa2meses");
  check(r.ok === true, "resgate OK");
  const prof = await one<{ status: string; courtesy: boolean; nb: string }>(
    "SELECT subscription_status status, is_courtesy courtesy, next_billing_date::text nb FROM public.profiles WHERE id=$1", [A]);
  check(prof?.status === "active" && prof?.courtesy === true, "perfil ativo + cortesia (acesso liberado)");
  const noPix = await one<{ n: number }>("SELECT count(*)::int n FROM public.payment_orders WHERE user_id=$1", [A]);
  check((noPix?.n ?? 0) === 0, "resgate NÃO cria payment_order/PIX (§8/§30)");
  const twoM = await one<{ ok: boolean }>(
    "SELECT (benefit_ends_at = benefit_starts_at + interval '2 months') AS ok FROM public.coupon_redemptions WHERE user_id=$1", [A]);
  check(!!twoM?.ok, "free_until = activated_at + 2 meses exatos (§3/§35)");
  // next_billing_date = data (fuso UTC-4) do fim do benefício — sem off-by-one à noite
  const nbOk = await one<{ ok: boolean }>(
    `SELECT (p.next_billing_date = (r.benefit_ends_at AT TIME ZONE '-04:00')::date) AS ok
       FROM public.profiles p JOIN public.coupon_redemptions r ON r.user_id=p.id WHERE p.id=$1`, [A]);
  check(!!nbOk?.ok, "next_billing_date = dia do fim do benefício em UTC-4 (Codex P1)");

  // 4) duplicação: 2º resgate rejeitado, 1 redemption só
  const r2 = await redeemCoupon(A, "CSA2MESES");
  check(r2.ok === false && r2.reason === "already_used", "2º resgate → already_used (§16/§37)");
  const oneRow = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE user_id=$1", [A]);
  check((oneRow?.n ?? 0) === 1, "exatamente 1 redemption após 2 tentativas");
  await cleanup(A);

  // 5) concorrência: 2 resgates simultâneos → 1 redemption
  const B = "00000000-0000-0000-0000-0000000000e2";
  await mkUser(B, "concorrente@t.com");
  const [c1, c2] = await Promise.all([redeemCoupon(B, "CSA2MESES"), redeemCoupon(B, "CSA2MESES")]);
  const okCount = [c1, c2].filter((x) => x.ok).length;
  const rows = await one<{ n: number }>("SELECT count(*)::int n FROM public.coupon_redemptions WHERE user_id=$1", [B]);
  check(okCount === 1 && (rows?.n ?? 0) === 1, `concorrência: 1 sucesso, 1 redemption (obtido ok=${okCount}, rows=${rows?.n}) (§7/§36)`);
  await cleanup(B);

  // 6) elegibilidade: usuário que já pagou → not_eligible
  const C = "00000000-0000-0000-0000-0000000000e3";
  await mkUser(C, "pagante@t.com", { paid: true });
  const vp = await validateCoupon(C, "CSA2MESES");
  check(vp.valid === false && vp.reason === "not_eligible", "usuário pagante → not_eligible (§5/§38)");
  const rp = await redeemCoupon(C, "CSA2MESES");
  check(rp.ok === false, "resgate de pagante rejeitado (backend, não confia no front)");
  await cleanup(C);

  // 6b) PIX pendente é cancelado no resgate (não pode cobrar/estender após a cortesia)
  const P = "00000000-0000-0000-0000-0000000000e5";
  await mkUser(P, "pendente@t.com");
  await query(`INSERT INTO public.payment_orders(user_id,amount,provider,payment_method,status,idempotency_key)
               VALUES ($1,9.99,'mercadopago','pix','pending',$2)`, [P, "pend-" + P]);
  const rpx = await redeemCoupon(P, "CSA2MESES");
  check(rpx.ok === true, "resgate OK mesmo com PIX pendente na conta");
  const pend = await one<{ n: number }>(
    "SELECT count(*)::int n FROM public.payment_orders WHERE user_id=$1 AND status='pending'", [P]);
  check((pend?.n ?? 0) === 0, "PIX pendente foi cancelado no resgate (Codex P1)");
  const canc = await one<{ n: number }>(
    "SELECT count(*)::int n FROM public.payment_orders WHERE user_id=$1 AND status='cancelled'", [P]);
  check((canc?.n ?? 0) === 1, "ordem pendente virou cancelled (não aprovável depois)");
  await cleanup(P);

  // 7) boundaries de janela (cupons de teste com ends/starts relativos)
  const D = "00000000-0000-0000-0000-0000000000e4";
  await mkUser(D, "boundary@t.com");
  await query(`INSERT INTO public.coupons(code,code_normalized,name,benefit_amount,benefit_unit,benefit_months,active,status,new_users_only,activation_ends_at)
               VALUES ('EXPIRADO','EXPIRADO','exp',2,'month',2,true,'active',true, now() - interval '1 second') ON CONFLICT (code_normalized) DO NOTHING`);
  await query(`INSERT INTO public.coupons(code,code_normalized,name,benefit_amount,benefit_unit,benefit_months,active,status,new_users_only,activation_starts_at,activation_ends_at)
               VALUES ('FUTURO','FUTURO','fut',2,'month',2,true,'active',true, now() + interval '1 hour', now() + interval '2 hours') ON CONFLICT (code_normalized) DO NOTHING`);
  const ve = await validateCoupon(D, "EXPIRADO"); check(ve.reason === "expired", "cupom expirado → expired (§14/§18)");
  const vf = await validateCoupon(D, "FUTURO");   check(vf.reason === "not_started", "cupom futuro → not_started");
  const vi = await validateCoupon(D, "NAOEXISTE"); check(vi.reason === "invalid", "cupom inexistente → invalid (§13)");
  const re = await redeemCoupon(D, "EXPIRADO");   check(re.ok === false && re.reason === "expired", "resgate de expirado rejeitado atomicamente");
  await cleanup(D);
  await query("DELETE FROM public.coupons WHERE code_normalized IN ('EXPIRADO','FUTURO')");

  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — campanha de cupom CSA2MESES");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
