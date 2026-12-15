// E2E da durabilidade do ingresso WhatsApp (TM-012). Prova, no nível de dados:
//  - persist ANTES do ack: a mensagem existe assim que persistida;
//  - dedup por message_id (ON CONFLICT DO NOTHING) — reentrega não duplica;
//  - o reaper enxerga 'received' presos e para de ver após 'processed'.
// Requer DATABASE_URL de uma DB isolada com as migrations.
import { query } from "../src/db";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const REAPER = `SELECT count(*)::int n FROM public.wa_inbound
  WHERE status='received' AND attempts < 5 AND received_at < now() - ($1 || ' seconds')::interval`;

async function main() {
  const id = "wamid.TM012_TEST";
  await query("DELETE FROM public.wa_inbound WHERE message_id=$1", [id]);

  // 1) persist antes do ack
  const r1 = await query("INSERT INTO public.wa_inbound(message_id,provider,payload,status) VALUES ($1,'cloud','{}'::jsonb,'received') ON CONFLICT (message_id) DO NOTHING", [id]);
  check(r1.rowCount === 1, "persistência inicial insere 1 linha (antes do ack)");
  const exists = (await query<{ n: number }>("SELECT count(*)::int n FROM public.wa_inbound WHERE message_id=$1", [id])).rows[0].n;
  check(exists === 1, "mensagem durável imediatamente após persistir");

  // 2) reentrega (mesmo message_id) — ON CONFLICT DO NOTHING
  const r2 = await query("INSERT INTO public.wa_inbound(message_id,provider,payload,status) VALUES ($1,'cloud','{}'::jsonb,'received') ON CONFLICT (message_id) DO NOTHING", [id]);
  check(r2.rowCount === 0, "reentrega não insere (dedup por message_id)");

  // 3) reaper: backdata p/ 'received' antigo → elegível
  await query("UPDATE public.wa_inbound SET received_at = now() - interval '5 minutes' WHERE message_id=$1", [id]);
  let n = (await query<{ n: number }>(REAPER, ["120"])).rows[0].n;
  check(n >= 1, "reaper enxerga 'received' preso (>120s)");

  // 4) após 'processed', reaper ignora
  await query("UPDATE public.wa_inbound SET status='processed', processed_at=now() WHERE message_id=$1", [id]);
  n = (await query<{ n: number }>(REAPER, ["120"])).rows[0].n;
  check(n === 0, "reaper ignora mensagens já 'processed'");

  await query("DELETE FROM public.wa_inbound WHERE message_id=$1", [id]);
  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — durabilidade do ingresso (TM-012)");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
