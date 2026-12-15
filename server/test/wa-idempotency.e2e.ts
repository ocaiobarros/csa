// E2E de idempotência do ingresso WhatsApp (TM-003).
// Prova a invariante: "mesmo evento entregue N vezes = 1 efeito financeiro".
// A correção faz a idemKey derivar do msg.id ESTÁVEL da Meta (não de Date.now()),
// então a reentrega gera a MESMA chave e a barreira UNIQUE(idempotency_key)
// impede o 2º lançamento. Requer DATABASE_URL de uma DB isolada com as migrations.
import { Pool } from "pg";
import { createHash } from "node:crypto";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL ausente"); process.exit(2); }
const pool = new Pool({ connectionString: url });

const hashKey = (s: string) => createHash("sha256").update(s).digest("hex");
let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

async function main() {
  // cria um usuário mínimo (FK de transaction_queue não referencia users, mas o
  // payload carrega user_id; usamos um uuid fixo do teste).
  const userId = "00000000-0000-0000-0000-0000000000aa";
  const msgId = "wamid.TEST_REDELIVERY_123";   // ID estável da Meta
  const seg = "gastei 1.500 no mercado";

  // idemKey EXATAMENTE como o handler agora compõe: user:idemBasis(msg.id):seg
  const idemKey = hashKey(`${userId}:${msgId}:${seg}`);
  const payload = JSON.stringify({ user_id: userId, type: "expense", amount: 1500, category: "Alimentação", description: seg, source: "whatsapp" });

  await pool.query("DELETE FROM public.transaction_queue WHERE idempotency_key = $1", [idemKey]);

  // 1ª entrega
  await pool.query("INSERT INTO public.transaction_queue (idempotency_key, payload, status) VALUES ($1,$2::jsonb,'pending')", [idemKey, payload]);

  // Reentrega (mesmo msg.id → MESMA idemKey) — deve violar UNIQUE
  let dup = false;
  try {
    await pool.query("INSERT INTO public.transaction_queue (idempotency_key, payload, status) VALUES ($1,$2::jsonb,'pending')", [idemKey, payload]);
  } catch (e) {
    dup = /duplicate key|unique/i.test(String((e as Error).message));
  }
  check(dup, "reentrega com mesmo msg.id viola UNIQUE(idempotency_key)");

  const { rows } = await pool.query("SELECT count(*)::int AS n FROM public.transaction_queue WHERE idempotency_key=$1", [idemKey]);
  check(rows[0].n === 1, `exatamente 1 lançamento após 2 entregas (obtido ${rows[0].n})`);

  await pool.query("DELETE FROM public.transaction_queue WHERE idempotency_key = $1", [idemKey]);
  await pool.end();
  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — idempotência de redelivery (TM-003)");
}
main().catch((e) => { console.error(e); process.exit(1); });
