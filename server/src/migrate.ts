// Runner de migrations simples e determinístico.
// Aplica, em ordem alfabética, os arquivos server/migrations/*.sql que ainda
// não foram aplicados. Cada migration roda em sua própria transação e é
// registrada em schema_migrations. Idempotente: rodar de novo é no-op.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "./db";
import { logger } from "./logger";

const MIGRATIONS_DIR = join(__dirname, "..", "migrations");

async function ensureTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename   text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

async function appliedSet(): Promise<Set<string>> {
  const { rows } = await pool.query<{ filename: string }>(
    "SELECT filename FROM public.schema_migrations",
  );
  return new Set(rows.map((r) => r.filename));
}

// Chave fixa do advisory lock: serializa migradores concorrentes (deploy simultâneo)
// — só um processo aplica migrations por vez.
const MIGRATION_LOCK_KEY = 918273645;

// Remove APENAS o par externo BEGIN;…COMMIT; do arquivo: o RUNNER controla UMA
// transação por migration (SQL + registro atômicos). BEGIN;/COMMIT; internos são
// raros e perigosos (um COMMIT interno encerraria a transação do runner) — se
// sobrarem, falha ALTO em vez de mangle silencioso. Migrations sem transação não
// são afetadas. (Nenhuma migration usa CREATE INDEX CONCURRENTLY.)
function stripOuterTx(sql: string): string {
  let out = sql.replace(/^\s*BEGIN\s*;\s*$/im, ""); // 1º BEGIN; (sem /g)
  const commits = [...out.matchAll(/^\s*COMMIT\s*;\s*$/gim)];
  if (commits.length) {
    const last = commits[commits.length - 1];
    const at = last.index ?? 0;
    out = out.slice(0, at) + out.slice(at + last[0].length); // último COMMIT;
  }
  if (/^\s*(BEGIN|COMMIT)\s*;\s*$/im.test(out)) {
    throw new Error("migration com múltiplos BEGIN;/COMMIT; — inseguro para transação única do runner");
  }
  return out;
}

export async function runMigrations(): Promise<void> {
  const lockClient = await pool.connect();
  try {
    // Serializa: dois migradores concorrentes não aplicam a mesma migration.
    await lockClient.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await ensureTable();
    const done = await appliedSet();

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    let applied = 0;
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = stripOuterTx(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
      const client = await pool.connect();
      try {
        // UMA transação para o PAR (aplicar SQL + registrar): se o processo morrer no
        // meio, AMBOS revertem — nunca "schema mudou mas migration não consta" (P0.5).
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING",
          [file],
        );
        await client.query("COMMIT");
        applied++;
        logger.info({ file }, "Migration aplicada");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        logger.error({ file, err }, "Falha ao aplicar migration");
        throw err;
      } finally {
        client.release();
      }
    }

    logger.info({ applied, total: files.length }, "Migrations concluídas");
  } finally {
    await lockClient.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
    lockClient.release();
  }
}

// Execução direta: `node dist/migrate.js`
if (require.main === module) {
  runMigrations()
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error({ err }, "Migration falhou");
      process.exit(1);
    });
}
