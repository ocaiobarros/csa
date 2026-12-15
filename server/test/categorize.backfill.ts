// BACKFILL de categorização (Fase 1) — idempotente e reversível, com CHECKPOINT.
// Preenche category + colunas novas (normalized_description, category_confidence,
// category_source='legacy_import', category_status, movement_class) SEM tocar
// amount/type/direção/data/saldo/documento/id. Determinístico → reprocessar é no-op de valor.
// Uso: set -a; source /etc/csa-infra/server.env; set +a; npx tsx test/categorize.backfill.ts <user_id> [--apply]
import { writeFileSync } from "node:fs";
import { query, one, withTransaction } from "../src/db";
import { classify } from "../src/ai/categorize";

interface Row { id: string; type: "income" | "expense"; amount: string; description: string | null; }

(async () => {
  const userId = process.argv[2];
  const apply = process.argv.includes("--apply");
  if (!userId) { console.error("uso: tsx test/categorize.backfill.ts <user_id> [--apply]"); process.exit(2); }

  const owner = (await one<{ full_name: string | null }>(`SELECT full_name FROM public.profiles WHERE id=$1`, [userId]))?.full_name ?? null;
  const { rows } = await query<Row>(`SELECT id, type, amount::text, description FROM public.transactions WHERE user_id=$1`, [userId]);

  // saldo/totais ANTES (invariância)
  const before = await one<{ n: number; net: string; inc: string; exp: string }>(
    `SELECT count(*)::int n, round(sum(CASE WHEN type='income' THEN amount ELSE -amount END),2)::text net,
            round(sum(amount) FILTER (WHERE type='income'),2)::text inc, round(sum(amount) FILTER (WHERE type='expense'),2)::text exp
       FROM public.transactions WHERE user_id=$1`, [userId]);

  if (!apply) {
    // CHECKPOINT: backup do estado atual (id, category atual) — reversão fina.
    const cur = await query<{ id: string; category: string; movement_class: string | null }>(
      `SELECT id, category, movement_class FROM public.transactions WHERE user_id=$1`, [userId]);
    const path = `/var/backups/csa-infra/categorize-checkpoint-${userId}.csv`;
    writeFileSync(path, "id,category,movement_class\n" + cur.rows.map((r) => `${r.id},${JSON.stringify(r.category)},${r.movement_class ?? ""}`).join("\n"));
    console.log(`CHECKPOINT salvo: ${path} (${cur.rows.length} linhas)`);
    console.log("MODO DRY-RUN (sem --apply): nada foi escrito. Rode com --apply para o backfill definitivo.");
    console.log(`ANTES: count=${before!.n} net=${before!.net} in=${before!.inc} out=${before!.exp}`);
    process.exit(0);
  }

  // BACKFILL idempotente numa única transação.
  await withTransaction(async (client) => {
    for (const r of rows) {
      const c = classify(r.description ?? "", r.type, { ownerName: owner });
      await client.query(
        `UPDATE public.transactions
            SET category=$2, normalized_description=$3, category_confidence=$4,
                category_source='legacy_import', category_status=$5, movement_class=$6
          WHERE id=$1`,
        [r.id, c.category, c.normalized, c.confidence, c.status, c.movementClass]);
    }
  });

  // saldo/totais DEPOIS (deve ser idêntico)
  const after = await one<{ n: number; net: string; inc: string; exp: string }>(
    `SELECT count(*)::int n, round(sum(CASE WHEN type='income' THEN amount ELSE -amount END),2)::text net,
            round(sum(amount) FILTER (WHERE type='income'),2)::text inc, round(sum(amount) FILTER (WHERE type='expense'),2)::text exp
       FROM public.transactions WHERE user_id=$1`, [userId]);
  const invariant = before!.n === after!.n && before!.net === after!.net && before!.inc === after!.inc && before!.exp === after!.exp;

  console.log(`BACKFILL aplicado: ${rows.length} lançamentos classificados.`);
  console.log(`ANTES : count=${before!.n} net=${before!.net} in=${before!.inc} out=${before!.exp}`);
  console.log(`DEPOIS: count=${after!.n} net=${after!.net} in=${after!.inc} out=${after!.exp}`);
  console.log(`INVARIÂNCIA (saldo/entradas/saídas): ${invariant ? "PASS ✓" : "FALHOU ✗"}`);
  process.exit(0);
})().catch((e) => { console.error("ERRO:", (e as Error).message); process.exit(1); });
