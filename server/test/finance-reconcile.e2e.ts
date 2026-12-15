// Reconciliação financeira AO CENTAVO (TM-010). Prova que a fonte canônica
// (lib/financeSummary) — usada agora pelo WhatsApp e pelo /api/dashboard —
// aplica as MESMAS regras: opening incluído no saldo; transferências e
// needs_review NÃO entram em consumo/receita, mas afetam o saldo bancário.
// Requer DATABASE_URL de uma DB isolada com as migrations.
import { query } from "../src/db";
import { bankBalance, periodTotals, openInvoicesTotal } from "../src/lib/financeSummary";

let failed = 0;
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

async function main() {
  const uid = "00000000-0000-0000-0000-0000000000b0";
  await query("DELETE FROM public.transactions WHERE user_id=$1", [uid]);
  await query("DELETE FROM public.accounts WHERE user_id=$1", [uid]);
  await query("DELETE FROM public.profiles WHERE id=$1", [uid]);
  await query("DELETE FROM public.users WHERE id=$1", [uid]);

  await query("INSERT INTO public.users(id,email,password_hash) VALUES ($1,'recon@t.com','x')", [uid]);
  await query("INSERT INTO public.profiles(id,opening_balance) VALUES ($1,1000.00)", [uid]);
  await query("INSERT INTO public.accounts(user_id,name,opening_balance) VALUES ($1,'Conta',500.00)", [uid]);

  const day = "2026-08-10";
  const ins = (type: string, cat: string, amount: number, mclass: string | null, status: string | null) =>
    query(
      `INSERT INTO public.transactions(user_id,type,category,amount,transaction_date,status,movement_class,category_status)
       VALUES ($1,$2,$3,$4,$5,'realized',$6,$7)`,
      [uid, type, cat, amount, day, mclass, status],
    );
  await ins("income", "Salário", 200, null, null);            // receita real
  await ins("expense", "Mercado", 50, null, null);            // consumo real
  await ins("expense", "Transferência", 100, "transfer", null); // saída transfer
  await ins("income", "Transferência", 100, "transfer", null);  // entrada transfer
  await ins("expense", "PIX", 30, null, "needs_review");        // pendente de revisão

  const saldo = await bankBalance(uid);
  const t = await periodTotals(uid, "2026-08-01", "2026-08-31");
  const aberto = await openInvoicesTotal(uid);

  // Esperados (ao centavo):
  // saldo = 1000 + 500 + 200 - 50 - 100 + 100 - 30 = 1620
  check(near(saldo, 1620), `saldo bancário acumulado = ${saldo} (esperado 1620)`);
  // consumo = só o expense simples (transfer e needs_review fora)
  check(near(t.consumo, 50), `consumo (MCLASS expense) = ${t.consumo} (esperado 50)`);
  // receita = só o income real (transfer fora)
  check(near(t.receita, 200), `receita (MCLASS income) = ${t.receita} (esperado 200)`);
  check(near(t.transfer, 200), `transferências = ${t.transfer} (esperado 200)`);
  check(near(t.needsReview, 30), `needs_review = ${t.needsReview} (esperado 30)`);
  check(near(aberto, 0), `fatura aberta = ${aberto} (esperado 0)`);
  // Invariante: consumo NÃO conta transferências nem needs_review (senão seria 180)
  check(!near(t.consumo, 180), "consumo NÃO infla com transfer+needs_review");

  await query("DELETE FROM public.transactions WHERE user_id=$1", [uid]);
  await query("DELETE FROM public.accounts WHERE user_id=$1", [uid]);
  await query("DELETE FROM public.profiles WHERE id=$1", [uid]);
  await query("DELETE FROM public.users WHERE id=$1", [uid]);

  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — reconciliação financeira ao centavo (TM-010)");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
