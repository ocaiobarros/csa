// E2E de CONTAS MANUAIS (paridade MF-007). Prova, contra API real:
//   • CRUD; saldo por conta (opening + net dos lançamentos vinculados) e consolidado;
//   • transferência entre contas move saldo entre elas SEM contar como consumo/receita;
//   • arquivar preserva o histórico (lançamentos mantêm account_id, saldo global igual);
//   • isolamento por usuário.
// SEGURO: usuários TEMP; limpa ao fim. Requer API no ar.
import { randomUUID, createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const near = (a: number, b: number) => Math.abs(Math.round(a * 100) - Math.round(b * 100)) === 0;
const API = `http://127.0.0.1:${config.port}`;

async function mkUser() {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`acc+${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,'X','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [u!.id]);
  return { id: u!.id, token: jwt.sign({ sub: u!.id, email: "a@example.invalid" }, config.jwtSecret, { expiresIn: "1h" }) };
}

(async () => {
  const owner = await mkUser();
  const attacker = await mkUser();
  const H = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
  const cleanup = async () => {
    for (const uid of [owner.id, attacker.id]) {
      await query(`DELETE FROM transactions WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM account_audit WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM accounts WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
    }
  };
  try {
    // cria 2 contas
    const c1 = (await (await fetch(`${API}/api/accounts`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ name: "Nubank", institution: "Nubank", type: "checking", opening_balance: 1000 }) })).json()) as { account: { id: string } };
    const c2 = (await (await fetch(`${API}/api/accounts`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ name: "Carteira", type: "cash", opening_balance: 200 }) })).json()) as { account: { id: string } };
    check(!!c1.account?.id && !!c2.account?.id, "criar 2 contas");

    // lançamentos vinculados: Nubank -100 (gasto), Carteira +50 (receita)
    const mkTx = (accId: string, type: string, amount: number, cat: string) => fetch(`${API}/api/transactions`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ type, category: cat, amount, account_id: accId }) });
    await mkTx(c1.account.id, "expense", 100, "Alimentação");
    await mkTx(c2.account.id, "income", 50, "Salário");

    // saldo por conta + consolidado
    const list = (await (await fetch(`${API}/api/accounts`, { headers: H(owner.token) })).json()) as { accounts: { id: string; balance: number; name: string }[]; consolidated: number };
    const nu = list.accounts.find((a) => a.name === "Nubank")!;
    const cart = list.accounts.find((a) => a.name === "Carteira")!;
    check(near(nu.balance, 900), `saldo Nubank = 1000 − 100 = 900 (obtido ${nu.balance})`);
    check(near(cart.balance, 250), `saldo Carteira = 200 + 50 = 250 (obtido ${cart.balance})`);
    check(near(list.consolidated, 1150), `consolidado = 900 + 250 = 1150 (obtido ${list.consolidated})`);

    // TRANSFERÊNCIA Nubank → Carteira R$ 300
    const tr = await fetch(`${API}/api/accounts/transfer`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ from_account_id: c1.account.id, to_account_id: c2.account.id, amount: 300 }) });
    check(tr.status === 201, `transferência entre contas (${tr.status})`);
    const list2 = (await (await fetch(`${API}/api/accounts`, { headers: H(owner.token) })).json()) as { accounts: { name: string; balance: number }[]; consolidated: number };
    check(near(list2.accounts.find((a) => a.name === "Nubank")!.balance, 600), "após transferência: Nubank 900 − 300 = 600");
    check(near(list2.accounts.find((a) => a.name === "Carteira")!.balance, 550), "após transferência: Carteira 250 + 300 = 550");
    check(near(list2.consolidated, 1150), "consolidado inalterado pela transferência (1150)");

    // a transferência NÃO conta como consumo nem receita (movement_class=transfer)
    const dash = (await (await fetch(`${API}/api/dashboard`, { headers: H(owner.token) })).json()) as { consumo: { total: number }; receita: { total: number }; transferencias: { total: number } };
    check(near(dash.consumo.total, 100), `consumo só o gasto real (100), transferência fora (obtido ${dash.consumo.total})`);
    check(near(dash.receita.total, 50), `receita só a entrada real (50), transferência fora (obtido ${dash.receita.total})`);
    check(dash.transferencias.total >= 600, `transferências aparecem à parte (${dash.transferencias.total})`);

    // ARQUIVAR preserva histórico
    const txBefore = await one<{ n: number; linked: number }>(`SELECT count(*)::int n, count(account_id)::int linked FROM transactions WHERE user_id=$1`, [owner.id]);
    const arch = await fetch(`${API}/api/accounts/${c1.account.id}`, { method: "DELETE", headers: H(owner.token) });
    const archBody = (await arch.json()) as { archived: boolean };
    check(arch.ok && archBody.archived, "arquivar conta (soft delete)");
    const afterList = (await (await fetch(`${API}/api/accounts`, { headers: H(owner.token) })).json()) as { accounts: any[] };
    check(!afterList.accounts.some((a) => a.name === "Nubank"), "conta arquivada some da lista ativa");
    const txAfter = await one<{ n: number; linked: number }>(`SELECT count(*)::int n, count(account_id)::int linked FROM transactions WHERE user_id=$1`, [owner.id]);
    check(txAfter!.n === txBefore!.n && txAfter!.linked === txBefore!.linked, "arquivar NÃO apaga lançamentos nem o vínculo (histórico preservado)");

    // FK RESTRICT: exclusão FÍSICA de conta com lançamentos é barrada (nem via SQL).
    // c2 (Carteira) tem lançamentos vinculados (income 50 + transferência).
    let fkBlocked = false;
    try { await query(`DELETE FROM public.accounts WHERE id=$1`, [c2.account.id]); } catch { fkBlocked = true; }
    check(fkBlocked, "FK RESTRICT barra exclusão física de conta com lançamentos (histórico nunca órfão)");

    // ISOLAMENTO
    const attackerList = (await (await fetch(`${API}/api/accounts`, { headers: H(attacker.token) })).json()) as { accounts: any[] };
    check(attackerList.accounts.length === 0, "isolamento: atacante não vê contas do dono");
    const crossPatch = await fetch(`${API}/api/accounts/${c2.account.id}`, { method: "PATCH", headers: H(attacker.token), body: JSON.stringify({ name: "hack" }) });
    check(crossPatch.status === 404, `isolamento: atacante não edita conta do dono (${crossPatch.status})`);
    const crossTransfer = await fetch(`${API}/api/accounts/transfer`, { method: "POST", headers: H(attacker.token), body: JSON.stringify({ from_account_id: c2.account.id, to_account_id: c1.account.id, amount: 10 }) });
    check(crossTransfer.status === 404, `isolamento: atacante não transfere de conta alheia (${crossTransfer.status})`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do ACCOUNTS E2E FALHARAM`); process.exit(1); }
  console.log("\nACCOUNTS E2E (saldo/consolidado, transferência sem contaminar, arquivar preserva, isolamento): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
