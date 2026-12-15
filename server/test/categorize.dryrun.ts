// DRY-RUN de categorização (Fase 1) — SOMENTE LEITURA. Classifica os lançamentos reais
// de um usuário SEM escrever nada. Prova: relatório por categoria/confiança/estado,
// lista de pendentes, amostra auditável, idempotência e invariância de saldo.
// Uso: set -a; source /etc/csa-infra/server.env; set +a; npx tsx test/categorize.dryrun.ts <user_id>
import { query, pool } from "../src/db";
import { classify } from "../src/ai/categorize";

interface Row { id: string; type: "income" | "expense"; amount: string; description: string | null; category: string; }

(async () => {
  const userId = process.argv[2];
  if (!userId) { console.error("uso: tsx test/categorize.dryrun.ts <user_id>"); process.exit(2); }
  const owner = (await query<{ full_name: string | null }>(`SELECT full_name FROM public.profiles WHERE id=$1`, [userId])).rows[0]?.full_name ?? null;
  const { rows } = await query<Row>(
    `SELECT id, type, amount::text, description, category FROM public.transactions WHERE user_id=$1 ORDER BY imported_at, source_sequence`, [userId]);

  // classificação (2x, para provar determinismo/idempotência)
  const passA = rows.map((r) => classify(r.description ?? "", r.type, { ownerName: owner }));
  const passB = rows.map((r) => classify(r.description ?? "", r.type, { ownerName: owner }));
  const idempotent = passA.every((c, i) => c.category === passB[i].category && c.movementClass === passB[i].movementClass && c.confidence === passB[i].confidence);

  // invariância de saldo: a classificação NÃO toca amount/type → totais idênticos
  const cents = (s: string) => Math.round(parseFloat(s) * 100);
  const inC = rows.filter((r) => r.type === "income").reduce((s, r) => s + cents(r.amount), 0);
  const outC = rows.filter((r) => r.type === "expense").reduce((s, r) => s + cents(r.amount), 0);

  // relatórios
  const byClass = new Map<string, { n: number; cents: number }>();
  const byCategory = new Map<string, number>();
  const byRule = new Map<string, number>();
  const auto = [], review = [];
  for (let i = 0; i < rows.length; i++) {
    const c = passA[i];
    const cur = byClass.get(c.movementClass) ?? { n: 0, cents: 0 };
    byClass.set(c.movementClass, { n: cur.n + 1, cents: cur.cents + cents(rows[i].amount) });
    byCategory.set(`${c.category} [${c.movementClass}]`, (byCategory.get(`${c.category} [${c.movementClass}]`) ?? 0) + 1);
    byRule.set(c.matchedRule ?? "∅", (byRule.get(c.matchedRule ?? "∅") ?? 0) + 1);
    (c.status === "auto" ? auto : review).push({ desc: (rows[i].description ?? "").slice(0, 40), type: rows[i].type, amount: rows[i].amount, ...c });
  }
  const N = rows.length;
  const autoN = auto.length, reviewN = review.length;

  console.log(`\n================ DRY-RUN CATEGORIZAÇÃO — ${N} lançamentos ================`);
  console.log(`IDEMPOTENTE (2 passadas idênticas): ${idempotent ? "SIM ✓" : "NÃO ✗"}`);
  console.log(`INVARIÂNCIA DE SALDO: income=R$${(inC/100).toFixed(2)} expense=R$${(outC/100).toFixed(2)} (classificação não altera amount/type)`);
  console.log(`\n--- por MOVEMENT_CLASS (n · valor) ---`);
  for (const cls of ["expense", "income", "transfer", "needs_review"]) {
    const v = byClass.get(cls) ?? { n: 0, cents: 0 };
    console.log(`  ${cls.padEnd(13)} ${String(v.n).padStart(4)}  R$ ${(v.cents/100).toFixed(2)}`);
  }
  const consumo = (byClass.get("expense")?.n ?? 0) + (byClass.get("income")?.n ?? 0);
  const transfN = byClass.get("transfer")?.n ?? 0;
  console.log(`\n--- MÉTRICAS (§6) ---`);
  console.log(`  % gastos/receitas classificados (auto): ${(100*consumo/N).toFixed(1)}%`);
  console.log(`  % transferências identificadas:          ${(100*transfN/N).toFixed(1)}%`);
  console.log(`  pendentes de revisão:                    ${reviewN}  ·  R$ ${((byClass.get("needs_review")?.cents ?? 0)/100).toFixed(2)}`);
  console.log(`  Outros como descarte: ${review.filter(r=>r.category==="Outros").length} (deve ser mínimo/justificado)`);
  console.log(`\n--- por CATEGORIA [classe] ---`);
  [...byCategory.entries()].sort((a,b)=>b[1]-a[1]).forEach(([k,v]) => console.log(`  ${String(v).padStart(4)}  ${k}`));
  console.log(`\n--- por REGRA que casou ---`);
  [...byRule.entries()].sort((a,b)=>b[1]-a[1]).forEach(([k,v]) => console.log(`  ${String(v).padStart(4)}  ${k}`));

  console.log(`\n--- AMOSTRA AUDITÁVEL: alta confiança (auto) — 20 primeiras ---`);
  auto.slice(0, 20).forEach((r) => console.log(`  [${r.category}] conf=${r.confidence} <- "${r.desc}" (${r.type} ${r.amount})`));
  console.log(`\n--- AMOSTRA AUDITÁVEL: PIX/boleto/tarifa/juros/transferência ---`);
  const kw = /pix|boleto|tarifa|juros|correcao|transfer|deb pix|cred pix|devolucao|fgts/i;
  [...auto, ...review].filter((r) => kw.test(r.desc)).slice(0, 25).forEach((r) => console.log(`  [${r.category}/${r.status}] conf=${r.confidence} rule=${r.matchedRule} <- "${r.desc}"`));

  console.log(`\n--- LISTA INTEGRAL DE PENDENTES (needs_review): ${review.length} ---`);
  review.forEach((r) => console.log(`  [${r.category}] <- "${r.desc}" (${r.type} ${r.amount})`));

  await pool.end();
})().catch((e) => { console.error("ERRO:", (e as Error).message); process.exit(1); });
