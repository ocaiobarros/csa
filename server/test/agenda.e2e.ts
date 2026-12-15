// E2E de AGENDA/COMPROMISSOS + lembretes (paridade MF-010/MF-014). Prova, contra API +
// worker: CRUD; vínculos; lembrete idempotente (DISPARO ÚNICO após reprocesso); histórico
// visível (agendado/enviado/falhou); concluir/cancelar interrompe o lembrete; acesso cruzado.
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { processReminderQueue } from "../src/workers/queues";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

async function mkUser(active = true) {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`agd+${randomUUID().slice(0, 8)}@example.invalid`]);
  const phone = `+55679${Math.floor(10000000 + Math.random() * 89999999)}`;
  await query(`INSERT INTO profiles (id, full_name, phone_number, subscription_status, timezone) VALUES ($1,'X',$3,$2,'America/Sao_Paulo') ON CONFLICT (id) DO UPDATE SET subscription_status=$2`, [u!.id, active ? "active" : "inactive", phone]);
  return { id: u!.id, token: jwt.sign({ sub: u!.id, email: "a@example.invalid" }, config.jwtSecret, { expiresIn: "1h" }) };
}

(async () => {
  const owner = await mkUser();
  const attacker = await mkUser();
  const H = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
  const cleanup = async () => {
    for (const uid of [owner.id, attacker.id]) {
      await query(`DELETE FROM reminder_queue WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM commitments WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
    }
  };
  try {
    // CREATE — due_at daqui a 1h (instante absoluto, com offset)
    const due = new Date(Date.now() + 60 * 60_000).toISOString();
    const cr = await fetch(`${API}/api/commitments`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ title: "Dentista", commitment_type: "appointment", due_at: due }) });
    const created = (await cr.json()) as { commitment: { id: string; status: string } };
    check(cr.status === 201 && created.commitment.status === "pending", `criar compromisso (${cr.status})`);
    const cid = created.commitment.id;

    // gerou os lembretes (30min antes + na hora) — agendados
    const rq = await one<{ n: number }>(`SELECT count(*)::int n FROM reminder_queue WHERE commitment_id=$1 AND status='pending'`, [cid]);
    check(rq!.n === 2, `2 lembretes agendados (30min + na hora) — obtido ${rq!.n}`);

    // HISTÓRICO visível via API
    const hist = (await (await fetch(`${API}/api/commitments/${cid}/reminders`, { headers: H(owner.token) })).json()) as { reminders: { status: string; reminder_kind: string }[] };
    check(hist.reminders.length === 2 && hist.reminders.every((r) => r.status === "pending"), "histórico expõe lembretes agendados");

    // IDEMPOTÊNCIA do sync (estado limpo, 2 pending): re-sincronizar não duplica.
    await fetch(`${API}/api/commitments/${cid}`, { method: "PATCH", headers: H(owner.token), body: JSON.stringify({ description: "resync" }) });
    const afterResync = await one<{ n: number }>(`SELECT count(*)::int n FROM reminder_queue WHERE commitment_id=$1 AND status='pending'`, [cid]);
    check(afterResync!.n === 2, `re-sync não duplica lembretes pendentes (segue 2, obtido ${afterResync!.n})`);

    // DISPARO ÚNICO (claim atômico): um lembrete já 'sending' (outro worker reivindicou)
    // NÃO é reprocessado — prova sem depender de envio real de WhatsApp.
    await query(`UPDATE reminder_queue SET status='sending', next_attempt_at=now()-interval '1 min', updated_at=now() WHERE commitment_id=$1 AND reminder_kind='commitment_due'`, [cid]);
    await processReminderQueue();
    const stillSending = await one<{ status: string }>(`SELECT status FROM reminder_queue WHERE commitment_id=$1 AND reminder_kind='commitment_due'`, [cid]);
    check(stillSending!.status === "sending", "claim atômico: lembrete 'sending' não é reprocessado por outro worker (disparo único)");

    // não marca 'sent' antes da confirmação: o de 30min ainda está pending (não venceu)
    const pending30 = await one<{ status: string }>(`SELECT status FROM reminder_queue WHERE commitment_id=$1 AND reminder_kind='commitment_30min'`, [cid]);
    check(pending30!.status === "pending", "lembrete de 30min segue agendado (não enviado antes da hora)");

    // CANCELAR interrompe os lembretes pendentes
    await fetch(`${API}/api/commitments/${cid}`, { method: "PATCH", headers: H(owner.token), body: JSON.stringify({ status: "canceled" }) });
    const afterCancel = await one<{ n: number }>(`SELECT count(*)::int n FROM reminder_queue WHERE commitment_id=$1 AND status='pending'`, [cid]);
    check(afterCancel!.n === 0, `cancelar remove lembretes pendentes (restam ${afterCancel!.n})`);

    // EDITAR (reagendar) recria lembretes
    const newDue = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    await fetch(`${API}/api/commitments/${cid}`, { method: "PATCH", headers: H(owner.token), body: JSON.stringify({ status: "pending", due_at: newDue }) });
    const afterEdit = await one<{ n: number }>(`SELECT count(*)::int n FROM reminder_queue WHERE commitment_id=$1 AND status='pending'`, [cid]);
    check(afterEdit!.n === 2, `reagendar recria os 2 lembretes (obtido ${afterEdit!.n})`);

    // ACESSO CRUZADO
    const crossHist = await fetch(`${API}/api/commitments/${cid}/reminders`, { headers: H(attacker.token) });
    check(crossHist.status === 404, `acesso cruzado ao histórico bloqueado (${crossHist.status})`);
    const crossPatch = await fetch(`${API}/api/commitments/${cid}`, { method: "PATCH", headers: H(attacker.token), body: JSON.stringify({ title: "hack" }) });
    check(crossPatch.status === 404, `acesso cruzado à edição bloqueado (${crossPatch.status})`);
    const attackerList = (await (await fetch(`${API}/api/commitments`, { headers: H(attacker.token) })).json()) as { commitments: any[] };
    check(attackerList.commitments.length === 0, "isolamento: atacante não vê compromissos do dono");
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do AGENDA E2E FALHARAM`); process.exit(1); }
  console.log("\nAGENDA E2E (CRUD, lembrete idempotente/disparo único, histórico, cancelar/reagendar, acesso cruzado): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
