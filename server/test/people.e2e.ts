// E2E de PESSOAS/CONTATOS (paridade MF-005). Prova, contra API real:
//   • CRUD server-side; busca por nome;
//   • vínculo cobrança→pessoa (charges_count) e ON DELETE SET NULL (excluir pessoa não apaga a cobrança);
//   • ISOLAMENTO: outro usuário não enxerga nem acessa pessoas do dono.
// SEGURO: usuários TEMP; limpa ao fim. Requer API no ar.
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

async function mkUser() {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`ppl+${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,'X','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [u!.id]);
  return { id: u!.id, token: jwt.sign({ sub: u!.id, email: "p@example.invalid" }, config.jwtSecret, { expiresIn: "1h" }) };
}

(async () => {
  const owner = await mkUser();
  const attacker = await mkUser();
  const H = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
  const cleanup = async () => {
    for (const uid of [owner.id, attacker.id]) {
      await query(`DELETE FROM charges WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM people WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
    }
  };
  try {
    // CREATE
    const cr = await fetch(`${API}/api/people`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ name: "João da Silva", role: "payer", document: "12345678909", phone: "67999998888" }) });
    const created = (await cr.json()) as { person: { id: string; role: string } };
    check(cr.status === 201 && created.person.role === "payer", `criar pessoa (${cr.status})`);
    const pid = created.person.id;

    // LIST + busca
    const listed = (await (await fetch(`${API}/api/people`, { headers: H(owner.token) })).json()) as { people: any[] };
    check(listed.people.length === 1 && listed.people[0].name === "João da Silva", "listar pessoa do dono");
    const byQ = (await (await fetch(`${API}/api/people?q=joão`, { headers: H(owner.token) })).json()) as { people: any[] };
    check(byQ.people.length === 1, "busca por nome");
    const byQnone = (await (await fetch(`${API}/api/people?q=zzz`, { headers: H(owner.token) })).json()) as { people: any[] };
    check(byQnone.people.length === 0, "busca sem resultado");

    // PATCH
    const up = await fetch(`${API}/api/people/${pid}`, { method: "PATCH", headers: H(owner.token), body: JSON.stringify({ role: "both", notes: "amigo" }) });
    check(up.ok, `editar pessoa (${up.status})`);

    // VÍNCULO: cria cobrança ligada à pessoa
    const chg = await fetch(`${API}/api/charges`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ direction: "receivable", counterparty_name: "João da Silva", amount: 100, person_id: pid }) });
    check(chg.ok, `cobrança vinculada à pessoa (${chg.status})`);
    const withCount = (await (await fetch(`${API}/api/people`, { headers: H(owner.token) })).json()) as { people: { charges_count: number }[] };
    check(withCount.people[0].charges_count === 1, `charges_count reflete o vínculo (${withCount.people[0].charges_count})`);

    // ISOLAMENTO
    const attackerList = (await (await fetch(`${API}/api/people`, { headers: H(attacker.token) })).json()) as { people: any[] };
    check(attackerList.people.length === 0, "isolamento: atacante não vê pessoas do dono");
    const crossPatch = await fetch(`${API}/api/people/${pid}`, { method: "PATCH", headers: H(attacker.token), body: JSON.stringify({ name: "hack" }) });
    check(crossPatch.status === 404, `isolamento: atacante não edita pessoa do dono (${crossPatch.status})`);
    const crossDel = await fetch(`${API}/api/people/${pid}`, { method: "DELETE", headers: H(attacker.token) });
    check(crossDel.status === 404, `isolamento: atacante não exclui pessoa do dono (${crossDel.status})`);

    // DELETE: excluir pessoa NÃO apaga a cobrança (ON DELETE SET NULL)
    const chargesBefore = await one<{ n: number }>(`SELECT count(*)::int n FROM charges WHERE user_id=$1`, [owner.id]);
    const del = await fetch(`${API}/api/people/${pid}`, { method: "DELETE", headers: H(owner.token) });
    check(del.status === 204, `excluir pessoa (${del.status})`);
    const chargesAfter = await one<{ n: number; linked: number }>(`SELECT count(*)::int n, count(person_id)::int linked FROM charges WHERE user_id=$1`, [owner.id]);
    check(chargesAfter!.n === chargesBefore!.n && chargesAfter!.linked === 0, `cobrança preservada, vínculo desfeito (n=${chargesAfter!.n}, linked=${chargesAfter!.linked})`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do PEOPLE E2E FALHARAM`); process.exit(1); }
  console.log("\nPEOPLE E2E (CRUD, busca, vínculo cobrança, isolamento, delete preserva cobrança): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
