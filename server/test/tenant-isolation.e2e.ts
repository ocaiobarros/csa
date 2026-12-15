// E2E negativo de isolamento de tenant (TM-023). Decisão: Opção B (isolamento na
// aplicação reforçado + teste de regressão), pois RLS traria risco maior nesta
// etapa. Este teste é a PROVA de que o acesso cross-account é NEGADO e trava
// regressões futuras (qualquer query que esqueça o filtro user_id quebra aqui).
// Requer: DATABASE_URL (DB isolada migrada) + API_BASE (app da branch no ar).
import { query, one } from "../src/db";
import { signToken } from "../src/auth/jwt";

const BASE = process.env.API_BASE;
if (!BASE) { console.error("API_BASE ausente"); process.exit(2); }
let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function main() {
  const A = "00000000-0000-0000-0000-0000000000a1";
  const B = "00000000-0000-0000-0000-0000000000b1";
  for (const [id, email] of [[A, "a@t.com"], [B, "b@t.com"]] as const) {
    await query("DELETE FROM public.users WHERE id=$1", [id]);
    await query("INSERT INTO public.users(id,email,password_hash) VALUES ($1,$2,'x')", [id, email]);
    await query("INSERT INTO public.profiles(id,subscription_status) VALUES ($1,'active')", [id]);
  }
  // Transação pertencente a A (inserida direto no banco).
  const tx = await one<{ id: string }>(
    `INSERT INTO public.transactions(user_id,type,category,amount,transaction_date,status)
     VALUES ($1,'expense','Mercado',50,'2026-08-10','realized') RETURNING id`, [A]);
  const txId = tx!.id;
  const tokA = signToken({ sub: A, email: "a@t.com" });
  const tokB = signToken({ sub: B, email: "b@t.com" });

  // B tenta LER a transação de A → deve ser NEGADO (404, não vaza).
  let r = await fetch(`${BASE}/api/transactions/${txId}`, { headers: auth(tokB) });
  check(r.status === 404, `B GET recurso de A => ${r.status} (esperado 404)`);

  // B tenta EXCLUIR a transação de A → NEGADO; a transação continua existindo.
  r = await fetch(`${BASE}/api/transactions/${txId}`, { method: "DELETE", headers: auth(tokB) });
  check(r.status === 404, `B DELETE recurso de A => ${r.status} (esperado 404)`);
  const still = (await query<{ n: number }>("SELECT count(*)::int n FROM public.transactions WHERE id=$1", [txId])).rows[0].n;
  check(still === 1, "recurso de A permanece após tentativa de DELETE por B (não excluído)");

  // A acessa o PRÓPRIO recurso → PERMITIDO.
  r = await fetch(`${BASE}/api/transactions/${txId}`, { headers: auth(tokA) });
  check(r.status === 200, `A GET próprio recurso => ${r.status} (esperado 200)`);

  // Sem token → 401 (autenticação exigida).
  r = await fetch(`${BASE}/api/transactions/${txId}`);
  check(r.status === 401, `sem token => ${r.status} (esperado 401)`);

  // A lista NÃO deve conter, para B, a transação de A.
  r = await fetch(`${BASE}/api/transactions`, { headers: auth(tokB) });
  const listB = await r.json().catch(() => ({}));
  const items: Array<{ id: string }> = listB.transactions ?? listB.items ?? [];
  check(!items.some((x) => x.id === txId), "lista de B NÃO contém a transação de A");

  // limpeza
  await query("DELETE FROM public.transactions WHERE id=$1", [txId]);
  await query("DELETE FROM public.profiles WHERE id = ANY($1::uuid[])", [[A, B]]);
  await query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [[A, B]]);

  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — isolamento de tenant (TM-023)");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
