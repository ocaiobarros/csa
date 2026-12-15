// E2E: dar o nome do assistente PELA CONVERSA no WhatsApp. Exige DATABASE_URL de teste.
import { randomUUID } from "node:crypto";
import { query, one, pool } from "../src/db";
import { maybeSetAssistantName } from "../src/whatsapp/assistantName";

let fail = 0;
(async () => {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`sn-${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO profiles (id,full_name,subscription_status) VALUES ($1,'A','active')`, [u!.id]);
  const val = async () => (await one<{ n: string | null }>(`SELECT assistant_name n FROM profiles WHERE id=$1`, [u!.id]))?.n ?? null;
  const t = async (msg: string, expReply: boolean, expName: string | null) => {
    const r = await maybeSetAssistantName(u!.id, msg);
    const n = await val();
    const ok = (!!r === expReply) && (n === expName);
    console.log(`${ok ? "PASS" : "FAIL"}: "${msg}" → ${r ? "resposta" : "null"} | nome=${n}`);
    if (!ok) fail++;
  };
  await t("seu nome é Valquíria", true, "Valquíria");
  await t("quero te chamar de jarvis", true, "Jarvis");            // title-case
  await t("muda seu nome pra Bianca Silva", true, "Bianca Silva"); // 2 palavras
  await t("gastei 20 no mercado", false, "Bianca Silva");          // transação → não é comando
  await t("o mercado se chama Extra", false, "Bianca Silva");      // sem gatilho → não dispara
  await t("esquece seu nome", true, null);                         // limpa
  await t("seu nome vai ser Nina", true, "Nina");

  await query(`DELETE FROM profiles WHERE id=$1`, [u!.id]).catch(() => {});
  await query(`DELETE FROM users WHERE id=$1`, [u!.id]).catch(() => {});
  console.log(fail === 0 ? "\nNOME PELA CONVERSA: TODOS PASSARAM ✅" : `\n${fail} FALHA(S) ❌`);
  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
})();
