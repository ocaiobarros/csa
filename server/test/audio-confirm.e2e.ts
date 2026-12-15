// E2E da confirmação de lançamento por áudio (TM-004). Prova que uma transação
// vinda de STT NÃO vira fato financeiro sem confirmação:
//   "não"    → não registra;
//   ambíguo  → não registra (retorna null; o router segue o fluxo);
//   "sim"    → registra (enfileira) e limpa a pendência.
// Requer DATABASE_URL de uma DB isolada com as migrations.
import { query, one } from "../src/db";
import { handleAudioConfirmReply, AUDIO_CONFIRM_STATE } from "../src/whatsapp/handlers";
import { setPendingState, getPendingState } from "../src/whatsapp/statementActions";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

async function main() {
  const uid = "00000000-0000-0000-0000-0000000000c4";
  const phone = "+5567999990000";
  await query("DELETE FROM public.transaction_queue WHERE payload->>'user_id'=$1", [uid]);
  await query("DELETE FROM public.conversation_state WHERE user_id=$1", [uid]);
  await query("DELETE FROM public.profiles WHERE id=$1", [uid]);
  await query("DELETE FROM public.users WHERE id=$1", [uid]);
  await query("INSERT INTO public.users(id,email,password_hash) VALUES ($1,'c4@t.com','x')", [uid]);
  await query("INSERT INTO public.profiles(id,subscription_status) VALUES ($1,'active')", [uid]);

  const mkCtx = (k: string) => ({
    tx: { type: "expense", amount: 500, category: "Mercado", description: null, recurrence: null },
    cardId: null, idemKey: k, message: "gastei 500 no mercado", timestamp: "2026-08-10T12:00:00.000Z", parserMethod: "ai",
  });
  const qCount = async () => (await one<{ n: number }>("SELECT count(*)::int n FROM public.transaction_queue WHERE payload->>'user_id'=$1", [uid]))!.n;

  // 1) "não" → não registra
  await setPendingState(uid, phone, AUDIO_CONFIRM_STATE, mkCtx("k-no"));
  let r = await handleAudioConfirmReply("test", uid, phone, mkCtx("k-no"), "não");
  check(r !== null && /não registrei/i.test(r!.reply), "'não' → cancela sem registrar");
  check((await qCount()) === 0, "fila vazia após 'não'");

  // 2) ambíguo ("talvez") → retorna null (router segue), NÃO registra
  await setPendingState(uid, phone, AUDIO_CONFIRM_STATE, mkCtx("k-amb"));
  r = await handleAudioConfirmReply("test", uid, phone, mkCtx("k-amb"), "talvez depois");
  check(r === null, "resposta ambígua → null (não confirma)");
  check((await qCount()) === 0, "fila vazia após resposta ambígua");

  // 3) "sim" → registra (enfileira) e limpa a pendência
  await setPendingState(uid, phone, AUDIO_CONFIRM_STATE, mkCtx("k-yes"));
  r = await handleAudioConfirmReply("test", uid, phone, mkCtx("k-yes"), "sim");
  check(r !== null && /registrad/i.test(r!.reply), "'sim' → registra");
  const row = await one<{ amount: string }>("SELECT payload->>'amount' AS amount FROM public.transaction_queue WHERE payload->>'user_id'=$1", [uid]);
  check(row !== null && Number(row!.amount) === 500, `enfileirou o valor confirmado (${row?.amount})`);
  const stillPending = await getPendingState(uid);
  check(stillPending === null, "pendência limpa após confirmar");

  await query("DELETE FROM public.transaction_queue WHERE payload->>'user_id'=$1", [uid]);
  await query("DELETE FROM public.conversation_state WHERE user_id=$1", [uid]);
  await query("DELETE FROM public.profiles WHERE id=$1", [uid]);
  await query("DELETE FROM public.users WHERE id=$1", [uid]);

  if (failed) { console.error(`\n${failed} FALHA(S)`); process.exit(1); }
  console.log("\nOK — confirmação de áudio (TM-004)");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
