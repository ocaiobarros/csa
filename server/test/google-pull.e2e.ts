// E2E da via dupla do Google Agenda (PULL Google → app). NÃO chama o Google: intercepta
// listEvents/getAccessToken via os módulos e injeta eventos falsos. Valida: cria
// compromissos a partir de eventos do Google, agenda lembrete, não reimporta os que NÓS
// empurramos (origin='push'), atualiza no diff, e remove quando o evento some. Precisa de
// DATABASE_URL de teste.
import { randomUUID } from "node:crypto";
import { query, one, pool } from "../src/db";
import { pullGoogleToApp } from "../src/lib/googleSync";
import type { GoogleEvent } from "../src/lib/googleCalendar";

let fail = 0;
const ck = (c: boolean, m: string) => { console.log(`${c ? "PASS" : "FAIL"}: ${m}`); if (!c) fail++; };

// Intercepta o fetch do Google Calendar (list) e devolve os eventos falsos. Qualquer
// outra URL cai no fetch real (não usado aqui).
let FAKE: GoogleEvent[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: unknown) => {
  const url = String(input);
  if (url.includes("/calendar/v3/calendars/primary/events") && (!init || (init as { method?: string }).method === undefined)) {
    return { ok: true, status: 200, json: async () => ({ items: FAKE }), text: async () => "" } as unknown as Response;
  }
  return realFetch(input as RequestInfo, init as RequestInit);
}) as typeof fetch;

const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000);
const iso = (d: Date) => d.toISOString();

(async () => {
  const email = `pull-${randomUUID().slice(0, 8)}@example.invalid`;
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [email]);
  const uid = u!.id;
  await query(`INSERT INTO profiles (id,full_name,subscription_status,timezone) VALUES ($1,'Pull Test','active','America/Campo_Grande')`, [uid]);

  try {
    // 1) Dois eventos criados "no Google": um com hora, um de dia inteiro.
    const TASKS_BOILER = "As mudanças feitas no título, na descrição ou nos anexos não serão salvas. Para fazer edições, acesse: https://tasks.google.com/task/UQdJ8SDZJKfkj861";
    FAKE = [
      // descrição SÓ com o rodapé do Google Tarefas → deve virar null
      { id: "g-timed", status: "confirmed", summary: "Dentista", description: TASKS_BOILER, start: { dateTime: iso(day(3)) }, end: { dateTime: iso(day(3)) } },
      // descrição real + rodapé → mantém só o texto real
      { id: "g-allday", status: "confirmed", summary: "Aniversário Ana", description: `Comprar presente\n\n${TASKS_BOILER}`, start: { date: iso(day(10)).slice(0, 10) }, end: { date: iso(day(11)).slice(0, 10) } },
    ];
    let r = await pullGoogleToApp(uid, "fake-token");
    ck(r.created === 2, `1ª sync cria 2 compromissos (created=${r.created})`);
    const coms = (await query<{ id: string; title: string; source: string; due_at: string }>(
      "SELECT id,title,source,due_at FROM commitments WHERE user_id=$1 ORDER BY due_at", [uid])).rows;
    ck(coms.length === 2 && coms.every((c) => c.source === "google"), `2 compromissos source=google`);
    ck(coms.some((c) => c.title === "Dentista") && coms.some((c) => c.title === "Aniversário Ana"), "títulos vieram do Google");
    // rodapé do Google Tarefas foi filtrado
    const desc = (await query<{ title: string; description: string | null }>("SELECT title, description FROM commitments WHERE user_id=$1", [uid])).rows;
    const dentista = desc.find((c) => c.title === "Dentista");
    const ana = desc.find((c) => c.title === "Aniversário Ana");
    ck(dentista?.description === null, `descrição só-boilerplate virou null (got=${JSON.stringify(dentista?.description)})`);
    ck(ana?.description === "Comprar presente", `descrição real preservada sem rodapé (got=${JSON.stringify(ana?.description)})`);
    ck(!desc.some((c) => (c.description ?? "").includes("tasks.google.com")), "nenhuma descrição contém link tasks.google.com");
    // lembrete agendado para o evento com hora (na janela futura)
    const rem = (await query<{ n: string }>("SELECT count(*)::text n FROM reminder_queue WHERE user_id=$1 AND status='pending'", [uid])).rows[0];
    ck(Number(rem.n) >= 1, `lembrete(s) agendado(s) (${rem.n})`);

    // 2) Idempotência: rerodar sem mudança não cria nada.
    r = await pullGoogleToApp(uid, "fake-token");
    ck(r.created === 0 && r.skipped >= 2, `2ª sync idempotente (created=${r.created} skipped=${r.skipped})`);
    ck((await query("SELECT 1 FROM commitments WHERE user_id=$1", [uid])).rows.length === 2, "continua com 2 compromissos");

    // 3) Não reimporta um evento que NÓS empurramos (origin='push').
    const pushedCom = await one<{ id: string }>(
      `INSERT INTO commitments (user_id,title,commitment_type,due_at,status,source) VALUES ($1,'Reunião interna','appointment',$2,'pending','app') RETURNING id`,
      [uid, iso(day(5))]);
    await query(`INSERT INTO google_synced_events (user_id,kind,ref_id,google_event_id,content_hash,origin) VALUES ($1,'commitment',$2,'g-pushed','h','push')`, [uid, pushedCom!.id]);
    FAKE = [...FAKE, { id: "g-pushed", status: "confirmed", summary: "Reunião interna", start: { dateTime: iso(day(5)) }, end: { dateTime: iso(day(5)) } }];
    r = await pullGoogleToApp(uid, "fake-token");
    const pulledPushed = (await query("SELECT 1 FROM google_synced_events WHERE user_id=$1 AND google_event_id='g-pushed' AND origin='pull'", [uid])).rows.length;
    ck(pulledPushed === 0, "evento que empurramos NÃO é reimportado como pull");
    ck((await query("SELECT 1 FROM commitments WHERE user_id=$1", [uid])).rows.length === 3, "3 compromissos (2 pull + 1 push manual)");

    // 4) Update: título muda no Google → atualiza o compromisso.
    FAKE = FAKE.map((e) => e.id === "g-timed" ? { ...e, summary: "Dentista (remarcado)" } : e);
    r = await pullGoogleToApp(uid, "fake-token");
    ck(r.updated === 1, `mudança de título gera update (updated=${r.updated})`);
    ck((await query("SELECT 1 FROM commitments WHERE user_id=$1 AND title='Dentista (remarcado)'", [uid])).rows.length === 1, "título atualizado no app");

    // 5) Delete: evento some do Google (dentro da janela) → compromisso removido.
    FAKE = FAKE.filter((e) => e.id !== "g-timed");
    r = await pullGoogleToApp(uid, "fake-token");
    ck(r.deleted === 1, `evento removido no Google apaga o compromisso (deleted=${r.deleted})`);
    ck((await query("SELECT 1 FROM commitments WHERE user_id=$1 AND title LIKE 'Dentista%'", [uid])).rows.length === 0, "compromisso do Dentista sumiu");
    ck((await query("SELECT 1 FROM google_synced_events WHERE user_id=$1 AND google_event_id='g-timed'", [uid])).rows.length === 0, "mapping do Dentista removido");
  } finally {
    await query("DELETE FROM reminder_queue WHERE user_id=$1", [uid]).catch(() => {});
    await query("DELETE FROM google_synced_events WHERE user_id=$1", [uid]).catch(() => {});
    await query("DELETE FROM commitments WHERE user_id=$1", [uid]).catch(() => {});
    await query("DELETE FROM profiles WHERE id=$1", [uid]).catch(() => {});
    await query("DELETE FROM users WHERE id=$1", [uid]).catch(() => {});
  }
  console.log(fail === 0 ? "\nPULL Google → app: TODOS PASSARAM ✅" : `\n${fail} FALHA(S) ❌`);
  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
})();
