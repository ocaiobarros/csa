// E2E do DASHBOARD (Fase 3). Prova, contra a API HTTP real:
//   • RECONCILIAÇÃO: saldo/entradas/saídas do dashboard == razão (SUM direto no banco);
//   • transferências e pendências NÃO entram em consumo/receita nem nos gráficos;
//   • pendências aparecem (nunca escondidas) e ficam DENTRO do saldo;
//   • totais server-side sobre o conjunto completo (não a página visível);
//   • cobertura de classificação honesta.
// Roda contra um usuário informado por env (default caio) — SOMENTE LEITURA.
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const near = (a: number, b: number) => Math.abs(Math.round(a * 100) - Math.round(b * 100)) === 0;
const API = `http://127.0.0.1:${config.port}`;
const UID = process.env.DASH_USER || "f2cfcc02-04c5-4994-8ed3-dd905788e73c";

(async () => {
  const email = (await one<{ email: string }>(`SELECT email FROM public.users WHERE id=$1`, [UID]))?.email;
  if (!email) { console.error("SKIP: usuário não encontrado"); await pool.end(); process.exit(0); }
  const token = jwt.sign({ sub: UID, email }, config.jwtSecret, { expiresIn: "1h" });
  const dash = await (await fetch(`${API}/api/dashboard`, { headers: { authorization: `Bearer ${token}` } })).json() as any;

  // ---- RAZÃO (verdade): agregados direto no banco, sem filtro de período (dash sem período) ----
  const ledger = await one<{ inc: number; exp: number; saldo: number; n: number }>(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE type='income'),0)::float inc,
            COALESCE(SUM(amount) FILTER (WHERE type='expense'),0)::float exp,
            COALESCE((SELECT opening_balance FROM public.profiles WHERE id=$1),0)::float
              + COALESCE(SUM(CASE WHEN type='income' THEN amount ELSE -amount END),0)::float saldo,
            COUNT(*)::int n
       FROM public.transactions WHERE user_id=$1 AND status <> 'planned'`, [UID]);

  // classe efetiva no banco (espelha o endpoint)
  const mcl = (k: string) => one<{ total: number; n: number }>(
    `SELECT COALESCE(SUM(amount),0)::float total, COUNT(*)::int n FROM public.transactions
      WHERE user_id=$1 AND status <> 'planned' AND
        (CASE WHEN category_status='needs_review' THEN 'needs_review'
              WHEN movement_class IN ('transfer','needs_review') THEN movement_class
              WHEN movement_class IN ('expense','income') THEN movement_class
              ELSE (CASE WHEN type='income' THEN 'income' ELSE 'expense' END) END) = $2`, [UID, k]);
  const expense = await mcl("expense"), income = await mcl("income"), transfer = await mcl("transfer"), review = await mcl("needs_review");

  // ---- RECONCILIAÇÃO ----
  check(near(dash.saldo_conta, ledger!.saldo), `saldo dashboard == razão (${dash.saldo_conta} == ${ledger!.saldo})`);
  check(near(dash.consumo.total, expense!.total), `consumo == Σ expense do razão (${dash.consumo.total} == ${expense!.total})`);
  check(near(dash.receita.total, income!.total), `receita == Σ income do razão (${dash.receita.total} == ${income!.total})`);
  check(near(dash.transferencias.total, transfer!.total), `transferências == Σ transfer (${dash.transferencias.total} == ${transfer!.total})`);
  check(near(dash.pendencias.total, review!.total), `pendências (R$) expostas == Σ needs_review (${dash.pendencias.total} == ${review!.total})`);

  // ---- transfer/pendências FORA dos gráficos de consumo ----
  const catTotal = dash.consumo.by_category.reduce((s: number, c: any) => s + c.total, 0);
  check(near(catTotal, dash.consumo.total), `Σ categorias == consumo total (gráfico não infla; ${catTotal} == ${dash.consumo.total})`);
  const catHasTransfer = dash.consumo.by_category.some((c: any) => c.category === "Transferência");
  check(!catHasTransfer, "categoria 'Transferência' NÃO aparece no gráfico de consumo");
  const payeeTotal = dash.consumo.by_payee.reduce((s: number, p: any) => s + p.total, 0);
  check(payeeTotal <= dash.consumo.total + 0.001, "principais favorecidos ⊆ consumo (não ultrapassa o total)");

  // ---- pendências dentro do saldo, fora do consumo ----
  check(review!.n > 0 ? dash.pendencias.count > 0 : true, `pendências não escondidas (count=${dash.pendencias.count}, ${dash.pendencias.pct}%)`);
  // saldo inclui as pendências (elas têm type income/expense) — conferido pela reconciliação do saldo acima.

  // ---- cobertura honesta ----
  check(dash.cobertura.total === ledger!.n, `cobertura sobre o conjunto COMPLETO (${dash.cobertura.total} == ${ledger!.n})`);
  check(dash.cobertura.classificado + dash.cobertura.pendente <= dash.cobertura.total, "cobertura: classificado + pendente ≤ total (sem dupla contagem)");
  check(dash.cobertura.pendente_valor > 0 ? dash.pendencias.total > 0 : true, "valor pendente exposto na cobertura (honesto)");

  console.log(`\n   saldo=${dash.saldo_conta} | consumo=${dash.consumo.total} (${dash.consumo.count}) | receita=${dash.receita.total} | transfer=${dash.transferencias.total} (${dash.transferencias.count}) | pend=${dash.pendencias.total} (${dash.pendencias.count}, ${dash.pendencias.pct}%) | cobertura=${dash.cobertura.classificado_pct}%`);

  await pool.end();
  if (failed) { console.error(`\n${failed} assert(s) do DASHBOARD E2E FALHARAM`); process.exit(1); }
  console.log("\nDASHBOARD E2E (reconciliação, transfer/pend fora do consumo, cobertura honesta): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
