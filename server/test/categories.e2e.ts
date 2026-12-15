// E2E de CATEGORIAS (paridade MF-008). Prova, contra API real + domínio:
//   • semeia categorias padrão na 1ª visita; CRUD de personalizadas;
//   • categoria padrão não pode ser excluída; nome duplicado bloqueado;
//   • CONEXÃO REAL AO DOMÍNIO: uma keyword de categoria do usuário classifica um
//     lançamento novo (userCategoryRules → classify); isolamento por usuário.
// SEGURO: usuários TEMP; limpa ao fim. Requer API no ar.
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { classify } from "../src/ai/categorize";
import { userCategoryRules } from "../src/lib/categories";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

async function mkUser() {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`cat+${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,'X','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [u!.id]);
  return { id: u!.id, token: jwt.sign({ sub: u!.id, email: "c@example.invalid" }, config.jwtSecret, { expiresIn: "1h" }) };
}

(async () => {
  const owner = await mkUser();
  const attacker = await mkUser();
  const H = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
  const cleanup = async () => {
    for (const uid of [owner.id, attacker.id]) {
      await query(`DELETE FROM categories WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
    }
  };
  try {
    // 1ª visita semeia padrão
    const seeded = (await (await fetch(`${API}/api/categories`, { headers: H(owner.token) })).json()) as { categories: any[] };
    check(seeded.categories.length >= 15 && seeded.categories.some((c) => c.name === "Alimentação" && c.is_default), `padrão semeadas na 1ª visita (${seeded.categories.length})`);
    const defAlim = seeded.categories.find((c) => c.name === "Alimentação");

    // padrão não pode ser excluída
    const delDef = await fetch(`${API}/api/categories/${defAlim.id}`, { method: "DELETE", headers: H(owner.token) });
    check(delDef.status === 409, `categoria padrão não é removível (${delDef.status})`);

    // criar personalizada com keyword
    const cr = await fetch(`${API}/api/categories`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ name: "Investimentos Cripto", type: "expense", color: "#f7931a", keywords: ["binance", "mercado bitcoin", "foxbit"] }) });
    const created = (await cr.json()) as { category: { id: string } };
    check(cr.status === 201 && !!created.category.id, `criar categoria personalizada (${cr.status})`);
    const custId = created.category.id;

    // nome duplicado bloqueado
    const dup = await fetch(`${API}/api/categories`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ name: "investimentos cripto" }) });
    check(dup.status === 409, `nome duplicado bloqueado (${dup.status})`);

    // CONEXÃO AO DOMÍNIO: a keyword classifica um lançamento novo (descrição sem colisão
    // com keywords padrão — "foxbit" é exclusiva da categoria custom).
    const rules = await userCategoryRules(owner.id);
    check(rules.some((r) => r.pattern.includes("foxbit") && r.category === "Investimentos Cripto"), "keyword vira regra de classificação (userCategoryRules)");
    const cls = classify("Deposito Foxbit", "expense", { userRules: rules });
    check(cls.category === "Investimentos Cripto" && cls.source === "user_rule", `keyword da categoria classifica novo lançamento → ${cls.category}`);

    // editar cor
    const up = await fetch(`${API}/api/categories/${custId}`, { method: "PATCH", headers: H(owner.token), body: JSON.stringify({ color: "#000000" }) });
    check(up.ok, `editar categoria (${up.status})`);

    // isolamento
    const attackerCats = (await (await fetch(`${API}/api/categories`, { headers: H(attacker.token) })).json()) as { categories: any[] };
    check(!attackerCats.categories.some((c) => c.name === "Investimentos Cripto"), "isolamento: atacante não vê categoria personalizada do dono");
    const crossPatch = await fetch(`${API}/api/categories/${custId}`, { method: "PATCH", headers: H(attacker.token), body: JSON.stringify({ name: "x" }) });
    check(crossPatch.status === 404, `isolamento: atacante não edita categoria do dono (${crossPatch.status})`);

    // excluir personalizada
    const del = await fetch(`${API}/api/categories/${custId}`, { method: "DELETE", headers: H(owner.token) });
    check(del.status === 204, `excluir categoria personalizada (${del.status})`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do CATEGORIES E2E FALHARAM`); process.exit(1); }
  console.log("\nCATEGORIES E2E (seed, CRUD, keyword→classify, isolamento): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
