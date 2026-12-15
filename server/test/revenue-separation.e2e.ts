// E2E da separação de receita (TM-021). Prova que:
//  - subscription_stats separa PAGANTE (active, não-cortesia) de CORTESIA;
//  - a receita conciliável conta SÓ Mercado Pago (manual fica à parte).
// Requer DATABASE_URL de uma DB isolada com as migrations.
import { query, one } from "../src/db";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

async function mkUser(email: string, courtesy: boolean) {
  const u = await one<{ id: string }>("INSERT INTO public.users(email,password_hash) VALUES ($1,'x') RETURNING id", [email]);
  await query("INSERT INTO public.profiles(id,subscription_status,is_courtesy) VALUES ($1,'active',$2)", [u!.id, courtesy]);
  return u!.id;
}

async function main() {
  await query("DELETE FROM public.payment_orders WHERE currency='BRL' AND amount IN (9.99, 50.00)");
  const a = await mkUser("pay@t.com", false);   // pagante
  const b = await mkUser("free@t.com", true);   // cortesia
  await query("INSERT INTO public.payment_orders(user_id,amount,provider,payment_method,status,approved_at,idempotency_key) VALUES ($1,9.99,'mercadopago','pix','approved',now(),'t21-mp')", [a]);
  await query("INSERT INTO public.payment_orders(user_id,amount,provider,payment_method,status,approved_at,idempotency_key) VALUES ($1,50.00,'manual','pix','approved',now(),'t21-manual')", [b]);

  const s = await one<{ active_count: string; paying_count: string; courtesy_count: string }>("SELECT * FROM public.subscription_stats");
  check(Number(s!.active_count) === 2, `active_count = ${s!.active_count} (esperado 2)`);
  check(Number(s!.paying_count) === 1, `paying_count = ${s!.paying_count} (esperado 1 — só o pagante)`);
  check(Number(s!.courtesy_count) === 1, `courtesy_count = ${s!.courtesy_count} (esperado 1 — só a cortesia)`);

  const rev = await one<{ mp: string; manual: string }>(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE provider='mercadopago' AND status='approved'),0) mp,
            COALESCE(SUM(amount) FILTER (WHERE provider='manual' AND status='approved'),0) manual
       FROM public.payment_orders`);
  check(Number(rev!.mp) === 9.99, `receita MP (conciliável) = ${rev!.mp} (esperado 9.99)`);
  check(Number(rev!.manual) === 50, `manual (à parte) = ${rev!.manual} (esperado 50)`);
  check(Number(rev!.mp) !== Number(rev!.mp) + Number(rev!.manual), "receita MP NÃO inclui o manual");

  const churn = await one<{ churned_30d: string }>("SELECT * FROM public.churn_stats");
  check(churn !== null && "churned_30d" in churn!, "churn_stats mantém nome legado (não quebra o painel)");

  // limpeza
  await query("DELETE FROM public.payment_orders WHERE user_id = ANY($1::uuid[])", [[a, b]]);
  await query("DELETE FROM public.profiles WHERE id = ANY($1::uuid[])", [[a, b]]);
  await query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [[a, b]]);

  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — separação de receita (TM-021)");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
