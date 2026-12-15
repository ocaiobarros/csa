// ⚠️  MUTA O LEDGER FINANCEIRO DE PRODUÇÃO (só com APPLY=1). Default = DRY-RUN.
// Protocolo (§I + autorização executiva): dry-run → guards → atômico → audit trail →
// delta de créditos/débitos == soma dos restaurados, senão ROLLBACK.
//   Dry-run:  npx tsx scripts/legacy-restore.ts
//   Executar: APPLY=1 npx tsx scripts/legacy-restore.ts
// Restaura os 11 DISTINCT missing (golden certificado); NÃO insere os 3 ambíguos
// (REVIEW_REQUIRED_LEGACY); backfill de metadado dos 432 corretos (sem mudar valor).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { withTransaction, query, one, pool } from "../src/db";

const U = "f2cfcc02-04c5-4994-8ed3-dd905788e73c";
const TZ = "-04:00";
const APPLY = process.env.APPLY === "1";
const K = (d: string, t: string, c: number) => `${d}|${t}|${c}`;
const money = () => one<{ credits: string; debits: string; n: string }>(
  `SELECT coalesce(sum(amount) FILTER (WHERE type='income'),0)::text credits,
          coalesce(sum(amount) FILTER (WHERE type='expense'),0)::text debits,
          count(*)::text n FROM public.transactions WHERE user_id=$1`, [U]);
const abort = (msg: string) => { console.error(`\n❌ ABORT: ${msg}\n(nenhuma alteração feita)`); process.exit(1); };

(async () => {
  console.log(APPLY ? "=== MODO APPLY (vai MUTAR o ledger) ===" : "=== DRY-RUN (nada será escrito; use APPLY=1 para executar) ===");

  const gRows = readFileSync("test/fixtures/caixa/golden.tsv", "utf8").trim().split("\n").slice(1)
    .map((l) => { const [doc, date, time, cents, dir] = l.split("\t"); return { doc, date, time, c: Number(cents), t: dir === "D" ? "expense" : "income" as "income" | "expense" }; });
  const gDates = new Set(gRows.map((g) => g.date));

  const { rows: ledger } = await query<{ d: string; t: string; c: number }>(
    "SELECT to_char(transaction_date,'YYYY-MM-DD') d, type::text t, round(amount*100)::int c FROM public.transactions WHERE user_id=$1 AND direction_evidence IS NULL", [U]);
  const L = new Map<string, number>(); for (const r of ledger.filter((r) => gDates.has(r.d))) L.set(K(r.d, r.t, r.c), (L.get(K(r.d, r.t, r.c)) ?? 0) + 1);
  const gCount = new Map<string, number>(); for (const g of gRows) gCount.set(K(g.date, g.t, g.c), (gCount.get(K(g.date, g.t, g.c)) ?? 0) + 1);
  const gByDA = new Map<string, number>(); for (const g of gRows) { const kk = `${g.date}|${g.c}`; gByDA.set(kk, (gByDA.get(kk) ?? 0) + 1); }

  const missingKeys: string[] = [];
  for (const [k, ng] of gCount) { const nl = L.get(k) ?? 0; for (let i = 0; i < ng - nl; i++) missingKeys.push(k); }
  const distinct = missingKeys.filter((m) => { const [d, , c] = m.split("|"); return (gByDA.get(`${d}|${c}`) ?? 0) === 1; });
  const ambiguous = missingKeys.filter((m) => { const [d, , c] = m.split("|"); return (gByDA.get(`${d}|${c}`) ?? 0) > 1; });
  const toRestore = distinct.map((m) => { const [d, t, c] = m.split("|"); const g = gRows.find((x) => x.date === d && x.t === t && x.c === Number(c))!; return { date: d, type: t as "income" | "expense", cents: Number(c), time: g.time, doc: g.doc }; });

  // ---- DRY-RUN detalhado (§3) + guards de pré-condição ----
  let unexpected = 0;
  console.log(`\nRESTORE_CANDIDATES=${toRestore.length}  AMBIGUOUS=${ambiguous.length}  (esperado 11 e 3)\n`);
  for (const r of toRestore) {
    const idem = createHash("sha256").update(`legacy-restore:${U}:${r.date}:${r.type}:${r.cents}`).digest("hex");
    const collision = await one<{ id: string }>("SELECT id FROM public.transactions WHERE idempotency_key=$1", [idem]);
    const ledgerEquiv = (L.get(K(r.date, r.type, r.cents)) ?? 0) > 0;
    const ok = !collision && !ledgerEquiv;
    if (!ok) unexpected++;
    console.log(`  ${r.date} ${r.time} | ${r.type} R$${(r.cents / 100).toFixed(2)} | doc=${r.doc} | evid=dc_suffix_legacy_restored | ledger_absent=${!ledgerEquiv} idem_collision=${!!collision} ${ok ? "OK" : "⚠️ UNEXPECTED"}`);
  }
  console.log(`\nAMBÍGUOS (→ REVIEW_REQUIRED_LEGACY, não inseridos):`);
  for (const m of ambiguous) { const [d, t, c] = m.split("|"); console.log(`  ${d} | ${t} R$${(Number(c) / 100).toFixed(2)} | motivo: mesmo (data,valor) de outra entrada (possível dedup)`); }

  if (toRestore.length !== 11) abort(`RESTORE_CANDIDATES=${toRestore.length} != 11`);
  if (ambiguous.length !== 3) abort(`AMBIGUOUS=${ambiguous.length} != 3`);
  if (unexpected !== 0) abort(`UNEXPECTED=${unexpected} != 0`);

  const before = await money();
  console.log(`\nBEFORE: n=${before!.n} credits=${before!.credits} debits=${before!.debits}`);

  if (!APPLY) { console.log("\n✅ DRY-RUN OK: 11 candidatos válidos, 3 ambíguos, 0 inesperado. Rode com APPLY=1 para executar."); await pool.end(); return; }

  // ---- EXECUÇÃO ATÔMICA ----
  let restored = 0, backfilled = 0;
  await withTransaction(async (client) => {
    for (const r of toRestore) {
      const idem = createHash("sha256").update(`legacy-restore:${U}:${r.date}:${r.type}:${r.cents}`).digest("hex");
      const ins = await client.query(
        `INSERT INTO public.transactions
           (user_id, type, category, description, amount, transaction_date, source, idempotency_key,
            occurred_at, occurred_time_precision, source_datetime_raw, imported_at, direction_evidence, reconciliation_status)
         VALUES ($1,$2::public.transaction_type,'Outros',$3,$4,$5::date,'caixa-legacy-restore',$6,
                 $7::timestamptz,'second',$8,now(),'dc_suffix_legacy_restored','NOT_AVAILABLE')
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [U, r.type, `CAIXA — restaurado de auditoria (golden ${r.doc})`, r.cents / 100, r.date, idem, `${r.date}T${r.time}${TZ}`, `${r.date} ${r.time}`]);
      if (ins.rows[0]) {
        restored++;
        await client.query(
          `INSERT INTO public.legacy_corrections (user_id, transaction_id, action, old_state, new_state, source, parser_version, reason)
           VALUES ($1,$2,'RESTORE_MISSING',NULL,$3::jsonb,'caixa_golden_446','caixa_account_period_v1','LEGACY_RESTORE_FROM_CERTIFIED_SOURCE')`,
          [U, ins.rows[0].id, JSON.stringify({ date: r.date, type: r.type, amount: r.cents / 100, time: r.time, doc: r.doc, direction_evidence: "dc_suffix_legacy_restored" })]);
      }
    }
    const bf = await client.query(
      `UPDATE public.transactions SET direction_evidence='dc_suffix_legacy_audited', reconciliation_status=COALESCE(reconciliation_status,'NOT_AVAILABLE')
        WHERE user_id=$1 AND direction_evidence IS NULL AND transaction_date = ANY($2::date[])`, [U, [...gDates]]);
    backfilled = bf.rowCount ?? 0;
    await client.query(
      `INSERT INTO public.legacy_corrections (user_id, action, new_state, source, parser_version, reason)
       VALUES ($1,'BACKFILL_METADATA',$2::jsonb,'caixa_golden_446','caixa_account_period_v1','METADATA_ONLY_NO_VALUE_CHANGE')`,
      [U, JSON.stringify({ rows: backfilled, fields: ["direction_evidence", "reconciliation_status"] })]);
    for (const m of ambiguous) { const [d, t, c] = m.split("|");
      await client.query(`INSERT INTO public.legacy_corrections (user_id, action, new_state, source, reason) VALUES ($1,'REVIEW_REQUIRED_LEGACY',$2::jsonb,'caixa_golden_446','AMBIGUOUS_POSSIBLE_DEDUP')`,
        [U, JSON.stringify({ date: d, type: t, amount: Number(c) / 100 })]); }
  });

  const after = await money();
  const cD = Math.round((Number(after!.credits) - Number(before!.credits)) * 100);
  const dD = Math.round((Number(after!.debits) - Number(before!.debits)) * 100);
  const expC = toRestore.filter((r) => r.type === "income").reduce((s, r) => s + r.cents, 0);
  const expD = toRestore.filter((r) => r.type === "expense").reduce((s, r) => s + r.cents, 0);
  console.log(`\nrestaurados=${restored} backfill=${backfilled} review=${ambiguous.length}`);
  console.log(`AFTER: n=${after!.n} credits=${after!.credits} debits=${after!.debits}`);
  console.log(`Δcredits=${cD / 100} (esperado ${expC / 100}) ${cD === expC ? "✅" : "❌"} · Δdebits=${dD / 100} (esperado ${expD / 100}) ${dD === expD ? "✅" : "❌"}`);
  if (cD !== expC || dD !== expD) abort("DELTA NÃO CONFERE — investigar (a transação foi commitada; considere restore do backup)");
  console.log("\n✅ CORREÇÃO LEGACY CONCLUÍDA E VERIFICADA.");
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
