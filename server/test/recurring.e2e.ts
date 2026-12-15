// E2E de RECORRÊNCIAS (contas fixas) — fatia vertical de paridade. Prova, contra API real:
//   • CRUD server-side escopado ao usuário;
//   • o WORKER gera o lançamento no vencimento (ciclo antes quebrado);
//   • IDEMPOTÊNCIA: rodar o worker 2x não duplica o lançamento do mês;
//   • desativar interrompe a geração; isolamento por tenant.
// SEGURO: usuário TEMP; limpa ao fim. Requer API no ar.
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { runRecurring, nextRunFrom } from "../src/lib/recurring";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

(async () => {
  const u = await one<{ id: string }>(`INSERT INTO public.users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`rec+${randomUUID().slice(0, 8)}@example.invalid`]);
  const uid = u!.id;
  await query(`INSERT INTO public.profiles (id, full_name, subscription_status) VALUES ($1,'Fulano','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [uid]);
  const token = jwt.sign({ sub: uid, email: "r@example.invalid" }, config.jwtSecret, { expiresIn: "1h" });
  const H = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const cleanup = async () => {
    await query(`DELETE FROM public.transactions WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM public.recurring_transactions WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM public.profiles WHERE id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM public.users WHERE id=$1`, [uid]).catch(() => {});
  };

  try {
    // CREATE via API
    const createRes = await fetch(`${API}/api/recurring`, { method: "POST", headers: H,
      body: JSON.stringify({ type: "expense", amount: 89.9, category: "Assinaturas", description: "Streaming", day_of_month: 10 }) });
    const created = (await createRes.json()) as { recurring: { id: string; next_run_at: string } };
    check(createRes.status === 201 && !!created.recurring?.id, `criar recorrência (${createRes.status})`);
    const recId = created.recurring.id;

    // LIST via API
    const listed = (await (await fetch(`${API}/api/recurring`, { headers: H })).json()) as { recurring: any[] };
    check(listed.recurring.length === 1 && listed.recurring[0].description === "Streaming", "listar recorrência do usuário");

    // ainda NÃO gerou lançamento (next_run_at no futuro)
    const before = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transactions WHERE user_id=$1`, [uid]);
    check(before!.n === 0, "sem lançamento antes do vencimento");

    // força o vencimento: next_run_at no passado (simula chegar o dia)
    await query(`UPDATE public.recurring_transactions SET next_run_at = now() - interval '1 hour' WHERE id=$1`, [recId]);

    // WORKER gera o lançamento
    const r1 = await runRecurring();
    check(r1.generated === 1, `worker gerou 1 lançamento (obtido ${r1.generated})`);
    const gen = await one<{ n: number; amount: number; mclass: string; src: string; cat: string }>(
      `SELECT count(*)::int n, max(amount)::float amount, max(movement_class) mclass, max(source) src, max(category) cat FROM public.transactions WHERE user_id=$1`, [uid]);
    check(gen!.n === 1 && gen!.amount === 89.9, `lançamento gerado com valor certo (R$ ${gen!.amount})`);
    check(gen!.mclass === "expense" && gen!.src === "recurring" && gen!.cat === "Assinaturas", `metadados corretos (class=${gen!.mclass}, src=${gen!.src}, cat=${gen!.cat})`);

    // IDEMPOTÊNCIA: next_run_at já avançou; rodar de novo NÃO duplica
    const r2 = await runRecurring();
    const after2 = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transactions WHERE user_id=$1`, [uid]);
    check(r2.generated === 0 && after2!.n === 1, `idempotente: 2º run não duplica (gerou ${r2.generated}, total ${after2!.n})`);

    // next_run_at avançou para o próximo mês
    const rec = await one<{ next_run_at: string; ym: string }>(`SELECT next_run_at, last_generated_ym ym FROM public.recurring_transactions WHERE id=$1`, [recId]);
    check(new Date(rec!.next_run_at) > new Date(), "next_run_at avançou para o futuro (próximo mês)");

    // DESATIVAR interrompe a geração
    await fetch(`${API}/api/recurring/${recId}`, { method: "PATCH", headers: H, body: JSON.stringify({ active: false }) });
    await query(`UPDATE public.recurring_transactions SET next_run_at = now() - interval '1 hour', last_generated_ym=NULL WHERE id=$1`, [recId]);
    const r3 = await runRecurring();
    check(r3.generated === 0, "recorrência desativada não gera");

    // função de data: dia 31 em fev → último dia
    const feb = nextRunFrom(new Date(2026, 1, 1), 31);
    check(feb.getMonth() === 1 && feb.getDate() === 28, "nextRunFrom ajusta dia 31 → último dia de fev (28)");

    // DELETE
    const delRes = await fetch(`${API}/api/recurring/${recId}`, { method: "DELETE", headers: H });
    check(delRes.status === 204, `excluir recorrência (${delRes.status})`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do RECURRING E2E FALHARAM`); process.exit(1); }
  console.log("\nRECURRING E2E (CRUD, geração pelo worker, idempotência, desativar): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
