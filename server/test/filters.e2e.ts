// E2E dos FILTROS AVANÇADOS server-side de transações (paridade MF-003). Prova, contra
// API real: filtro por tipo, categoria, conta, movement_class, busca, período, atraso +
// paginação (total). Tudo no SERVIDOR (não client-side). Isolamento por usuário.
import { randomUUID, createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

(async () => {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`flt+${randomUUID().slice(0, 8)}@example.invalid`]);
  const uid = u!.id;
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,'X','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [uid]);
  const token = jwt.sign({ sub: uid, email: "f@example.invalid" }, config.jwtSecret, { expiresIn: "1h" });
  const H = { authorization: `Bearer ${token}` };
  const acc = await one<{ id: string }>(`INSERT INTO accounts (user_id,name,type) VALUES ($1,'Nubank','checking') RETURNING id`, [uid]);
  const cleanup = async () => {
    await query(`DELETE FROM transactions WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM accounts WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
  };
  try {
    // seed: 10 despesas Alimentação (5 na conta), 3 receitas, 1 transferência, 1 vencida
    let i = 0;
    const ins = (type: string, cat: string, amount: number, desc: string, mc: string, accId: string | null, date: string, status = "realized", due: string | null = null) =>
      query(`INSERT INTO transactions (user_id,type,category,description,amount,transaction_date,status,due_date,source,idempotency_key,occurred_at,occurred_time_precision,imported_at,movement_class,category_status,category_source,category_confidence,account_id)
        VALUES ($1,$2::public.transaction_type,$3,$4,$5,$6::date,$7,$8,'app',$9,$6::timestamptz,'date',now(),$10::text,'confirmed','manual',1.0,$11)`,
        [uid, type, cat, desc, amount, date, status, due, createHash("sha256").update(`flt:${uid}:${i++}`).digest("hex"), mc, accId]);
    for (let k = 0; k < 10; k++) await ins("expense", "Alimentação", 10 + k, `iFood ${k}`, "expense", k < 5 ? acc!.id : null, "2026-08-10");
    for (let k = 0; k < 3; k++) await ins("income", "Salário", 100, `Sal ${k}`, "income", null, "2026-08-05");
    await ins("expense", "Transferência", 500, "PIX proprio", "transfer", acc!.id, "2026-08-12");
    await ins("expense", "Contas", 80, "Boleto atrasado", "expense", null, "2026-07-01", "planned", "2026-07-10");

    const list = async (qs: string) => (await (await fetch(`${API}/api/transactions${qs}`, { headers: H })).json()) as { transactions: any[]; total: number };

    const all = await list("?limit=100");
    check(all.total === 15, `total sem filtro = 15 (obtido ${all.total})`);
    const byType = await list("?type=income&limit=100");
    check(byType.total === 3 && byType.transactions.every((t) => t.type === "income"), `filtro type=income → 3 (obtido ${byType.total})`);
    const byCat = await list("?category=Alimentação&limit=100");
    check(byCat.total === 10, `filtro category=Alimentação → 10 (obtido ${byCat.total})`);
    const byAcc = await list(`?account_id=${acc!.id}&limit=100`);
    check(byAcc.total === 6, `filtro conta → 6 (5 alim + 1 transfer) (obtido ${byAcc.total})`);
    const byMc = await list("?movement_class=transfer&limit=100");
    check(byMc.total === 1 && byMc.transactions[0].category === "Transferência", `filtro movement_class=transfer → 1 (obtido ${byMc.total})`);
    const byQ = await list("?q=boleto&limit=100");
    check(byQ.total === 1 && byQ.transactions[0].description.includes("Boleto"), `busca q=boleto → 1 (obtido ${byQ.total})`);
    const overdue = await list("?overdue=1&limit=100");
    check(overdue.total === 1 && overdue.transactions[0].description.includes("atrasado"), `filtro overdue → 1 (obtido ${overdue.total})`);
    const byPeriod = await list("?from=2026-08-01&to=2026-08-06&limit=100");
    check(byPeriod.total === 3, `filtro período (só receitas de 05/08) → 3 (obtido ${byPeriod.total})`);

    // filtros COMBINADOS
    const combo = await list(`?type=expense&category=Alimentação&account_id=${acc!.id}&limit=100`);
    check(combo.total === 5, `filtros combinados (despesa+alim+conta) → 5 (obtido ${combo.total})`);

    // PAGINAÇÃO server-side
    const page1 = await list("?limit=5&offset=0");
    const page2 = await list("?limit=5&offset=5");
    check(page1.transactions.length === 5 && page1.total === 15, `paginação: página 1 = 5 de 15`);
    const ids1 = new Set(page1.transactions.map((t) => t.id));
    check(page2.transactions.every((t) => !ids1.has(t.id)), "paginação: página 2 não repete a 1");
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do FILTERS E2E FALHARAM`); process.exit(1); }
  console.log("\nFILTERS E2E (tipo/categoria/conta/classe/busca/atraso/período/combinados/paginação server-side): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
