import { Pool, types, type PoolClient, type QueryResultRow } from "pg";
import { config } from "./config";
import { logger } from "./logger";

// Coluna `date` (OID 1082): devolve a string crua "YYYY-MM-DD" em vez de um
// Date de JS. O driver, por padrão, converte para meia-noite LOCAL, que ao
// virar JSON sai como "2026-07-17T04:00:00.000Z" — e o frontend, esperando
// "YYYY-MM-DD", montava `new Date(isso + "T00:00:00")` → "Invalid Date". Como
// string, o dia é exatamente o que está no banco, sem susto de fuso.
types.setTypeParser(1082, (v) => v);

// Pool único de conexões. O backend conecta como um papel Postgres e faz
// TODA a autorização na aplicação (sempre filtrando por user_id do JWT).
export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on("error", (err) => {
  logger.error({ err }, "Erro inesperado no pool de conexões Postgres");
});

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<{ rows: T[]; rowCount: number }> {
  const res = await pool.query<T>(text, params as never[]);
  return { rows: res.rows, rowCount: res.rowCount ?? 0 };
}

export async function one<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const { rows } = await query<T>(text, params);
  return rows[0] ?? null;
}

// Executa fn dentro de uma transação; faz rollback em qualquer erro.
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore rollback error */
    }
    throw err;
  } finally {
    client.release();
  }
}

// Código de erro de violação de unique (idempotência).
export const PG_UNIQUE_VIOLATION = "23505";

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === PG_UNIQUE_VIOLATION;
}
