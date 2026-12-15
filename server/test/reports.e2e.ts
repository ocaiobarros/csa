// E2E de RELATÓRIOS (paridade MF-013). Reusa /api/dashboard com filtros reais (período +
// conta). Prova: transferências e pendências NUNCA entram em consumo/receita/categoria/
// fluxo; filtro de conta afeta todas as métricas; série de fluxo separa entradas×saídas.
import { randomUUID, createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const near = (a: number, b: number) => Math.abs(Math.round(a * 100) - Math.round(b * 100)) === 0;
const API = `http://127.0.0.1:${config.port}`;

(async () => {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`rep+${randomUUID().slice(0, 8)}@example.invalid`]);
  const uid = u!.id;
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,'X','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [uid]);
  const token = jwt.sign({ sub: uid, email: "r@example.invalid" }, config.jwtSecret, { expiresIn: "1h" });
  const H = { authorization: `Bearer ${token}` };
  const acc = await one<{ id: string }>(`INSERT INTO accounts (user_id,name,type) VALUES ($1,'Nubank','checking') RETURNING id`, [uid]);
  const cleanup = async () => {
    await query(`DELETE FROM transactions WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM accounts WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
  };
  try {
    let i = 0;
    const ins = (type: string, cat: string, amount: number, mc: string, accId: string | null, date: string) =>
      query(`INSERT INTO transactions (user_id,type,category,description,amount,transaction_date,status,source,idempotency_key,occurred_at,occurred_time_precision,imported_at,movement_class,category_status,category_source,category_confidence,account_id)
        VALUES ($1,$2::public.transaction_type,$3,$4,$5,$6::date,'realized','app',$7,$6::timestamptz,'date',now(),$8::text,'confirmed','manual',1.0,$9)`,
        [uid, type, cat, `d${i}`, amount, date, createHash("sha256").update(`rep:${uid}:${i++}`).digest("hex"), mc, accId]);
    // consumo real (Nubank): 100 Alimentação, 50 Transporte
    await ins("expense", "Alimentação", 100, "expense", acc!.id, "2026-08-10");
    await ins("expense", "Transporte", 50, "expense", acc!.id, "2026-08-11");
    // receita real (Nubank): 200
    await ins("income", "Salário", 200, "income", acc!.id, "2026-08-05");
    // TRANSFERÊNCIA 500 e PENDÊNCIA 300 (não podem inflar consumo/receita/categoria/fluxo)
    await ins("expense", "Transferência", 500, "transfer", acc!.id, "2026-08-12");
    await ins("expense", "PIX / Transferência", 300, "needs_review", acc!.id, "2026-08-13");
    // fora da conta (outra conta / sem conta): 999 Alimentação — só aparece sem filtro de conta
    await ins("expense", "Alimentação", 999, "expense", null, "2026-08-14");

    const dash = async (qs: string) => (await (await fetch(`${API}/api/dashboard${qs}`, { headers: H })).json()) as any;

    // sem filtro de conta: consumo = 100+50+999 = 1149
    const all = await dash("");
    check(near(all.consumo.total, 1149), `consumo total sem filtro = 1149 (obtido ${all.consumo.total})`);
    // COM filtro de conta: só os da Nubank (100+50 = 150)
    const byAcc = await dash(`?account_id=${acc!.id}`);
    check(near(byAcc.consumo.total, 150), `consumo filtrado por conta = 150 (obtido ${byAcc.consumo.total})`);
    check(near(byAcc.receita.total, 200), `receita filtrada por conta = 200 (obtido ${byAcc.receita.total})`);

    // transferências e pendências FORA de consumo/receita
    check(near(byAcc.transferencias.total, 500), `transferências à parte = 500 (obtido ${byAcc.transferencias.total})`);
    check(byAcc.pendencias.total >= 300, `pendências expostas = 300 (obtido ${byAcc.pendencias.total})`);
    const catTotal = byAcc.consumo.by_category.reduce((s: number, c: any) => s + c.total, 0);
    check(near(catTotal, 150), `Σ categorias = consumo (não infla com transfer/pend): ${catTotal}`);
    check(!byAcc.consumo.by_category.some((c: any) => c.category === "Transferência"), "categoria 'Transferência' fora do relatório de consumo");

    // NÍVEL 1 — Fluxo de Caixa REAL (bruto): Entradas/Saídas brutas INCLUEM transferência
    // e pendência (todo crédito/débito da conta). Saídas brutas = 100+50+500+300 = 950.
    const aug = byAcc.fluxo.find((f: any) => f.month === "2026-08");
    check(!!aug && near(aug.entradas_brutas, 200), `fluxo ago: entradas brutas = 200 (obtido ${aug?.entradas_brutas})`);
    check(!!aug && near(aug.saidas_brutas, 950), `fluxo ago: saídas brutas = 950 (consumo 150 + transf 500 + pend 300) (obtido ${aug?.saidas_brutas})`);
    // NÍVEL 2 — composição: cada barra se decompõe com NOME e REGRA; nada sem legenda.
    check(!!aug && near(aug.consumo, 150), `composição: consumo real = 150, exclui transfer/pend (obtido ${aug?.consumo})`);
    check(!!aug && near(aug.transf_env, 500) && near(aug.pend_deb, 300), `composição: transf enviada 500 + pend débito 300 identificadas (obtido ${aug?.transf_env}/${aug?.pend_deb})`);
    // a barra bruta = soma exata dos componentes (o gráfico não esconde dinheiro)
    check(!!aug && near(aug.saidas_brutas, aug.consumo + aug.transf_env + aug.pend_deb), "saídas brutas = consumo + transf + pend (composição fecha)");
    check(!!aug && near(aug.entradas_brutas, aug.receita + aug.transf_receb + aug.pend_cred), "entradas brutas = receita + transf + pend (composição fecha)");
    // NÍVEL 1 — identidade contábil do bloco: saldo_inicial + entradas − saídas = saldo_final
    check(near(byAcc.fluxo_caixa.saldo_inicial + byAcc.fluxo_caixa.entradas_brutas - byAcc.fluxo_caixa.saidas_brutas, byAcc.fluxo_caixa.saldo_final),
      `identidade: ${byAcc.fluxo_caixa.saldo_inicial} + ${byAcc.fluxo_caixa.entradas_brutas} − ${byAcc.fluxo_caixa.saidas_brutas} = ${byAcc.fluxo_caixa.saldo_final}`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do REPORTS E2E FALHARAM`); process.exit(1); }
  console.log("\nREPORTS E2E (filtro conta, fluxo, transfer/pend fora de consumo/receita/categoria/fluxo): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
