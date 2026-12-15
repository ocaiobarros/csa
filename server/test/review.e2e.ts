// E2E da UI de REVISÃO (Fase 2.5). Prova, contra a API HTTP real:
//   • fila de pendentes agrupada por favorecido;
//   • aplicação EM LOTE de categoria/classe → status confirmed, saem da fila;
//   • criação de REGRA do usuário; regra passa a classificar próximos lançamentos;
//   • saldo/entradas/saídas INVARIANTES (revisão não mexe em amount/type).
// SEGURO: usuário TEMPORÁRIO; limpa ao fim. Requer API no ar.
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { classify } from "../src/ai/categorize";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

(async () => {
  const u = await one<{ id: string }>(`INSERT INTO public.users (email, password_hash) VALUES ($1,'x') RETURNING id`, [`review+${randomUUID().slice(0, 8)}@example.invalid`]);
  const uid = u!.id;
  // assinante ativo (o apply é mutação → requer plano ativo, como um usuário real).
  await query(`INSERT INTO public.profiles (id, full_name, subscription_status) VALUES ($1,'Fulano','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [uid]);
  const token = jwt.sign({ sub: uid, email: "r@example.invalid" }, config.jwtSecret, { expiresIn: "1h" });
  const H = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const cleanup = async () => {
    await query(`DELETE FROM public.transaction_audit WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM public.transactions WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM public.category_rules WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM public.profiles WHERE id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM public.users WHERE id=$1`, [uid]).catch(() => {});
  };

  try {
    // seed: 3 PIX "Sprbt Interactive" pendentes + 1 outro pendente
    const mk = (desc: string, amount: number) => query(
      `INSERT INTO public.transactions (user_id, type, category, description, amount, transaction_date, source, movement_class, category_status, category_source, category_confidence)
       VALUES ($1,'expense','PIX / Transferência',$2,$3, current_date, 'whatsapp-foto','needs_review','needs_review','auto_rule',0.5)`,
      [uid, desc, amount]);
    await mk("PIX ENVIADO Sprbt Interactive ***071", 50);
    await mk("PIX ENVIADO Sprbt Interactive ***071", 30);
    await mk("PIX ENVIADO Sprbt Interactive ***071", 20);
    await mk("PIX ENVIADO Fulano Beltrano ***999", 10);

    const before = await one<{ n: number; out: string }>(`SELECT count(*)::int n, round(sum(amount),2)::text out FROM public.transactions WHERE user_id=$1`, [uid]);

    // fila de revisão agrupada
    const queue = await (await fetch(`${API}/api/transactions/review`, { headers: H })).json() as { total_pending: number; groups: { groupkey: string; n: number; ids: string[] }[] };
    check(queue.total_pending === 4, `fila com 4 pendentes (obtido ${queue.total_pending})`);
    const sprbt = queue.groups.find((g) => g.groupkey.includes("sprbt"));
    check(!!sprbt && sprbt.n === 3, `grupo "Sprbt" com 3 lançamentos (obtido ${sprbt?.n})`);

    // aplica em lote + cria regra
    const applyRes = await fetch(`${API}/api/transactions/review/apply`, { method: "POST", headers: H,
      body: JSON.stringify({ ids: sprbt!.ids, category: "Lazer", movement_class: "expense", create_rule: { pattern: "Sprbt Interactive" } }) });
    const applied = await applyRes.json() as { updated: number; rule: { pattern: string } | null };
    check(applied.updated === 3, `lote aplicado a 3 lançamentos (obtido ${applied.updated})`);
    check(applied.rule?.pattern === "sprbt interactive", `regra criada normalizada (obtido ${applied.rule?.pattern})`);

    // saíram da fila; agora só resta 1
    const queue2 = await (await fetch(`${API}/api/transactions/review`, { headers: H })).json() as { total_pending: number };
    check(queue2.total_pending === 1, `após confirmar, restam 1 pendente (obtido ${queue2.total_pending})`);

    // os 3 viraram Lazer/confirmed
    const done = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transactions WHERE user_id=$1 AND category='Lazer' AND category_status='confirmed'`, [uid]);
    check(done!.n === 3, `3 lançamentos agora Lazer/confirmed (obtido ${done!.n})`);

    // auditoria registrada
    const audit = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transaction_audit WHERE user_id=$1 AND field='category'`, [uid]);
    check((audit!.n ?? 0) >= 3, `trilha de auditoria gravada (${audit!.n} entradas de categoria)`);

    // invariância: saldo/soma intactos (revisão não mexe em amount/type)
    const after = await one<{ n: number; out: string }>(`SELECT count(*)::int n, round(sum(amount),2)::text out FROM public.transactions WHERE user_id=$1`, [uid]);
    check(before!.n === after!.n && before!.out === after!.out, `invariância: count/soma iguais (${before!.out} == ${after!.out})`);

    // regra aprendida classifica um NOVO lançamento igual (via classify + regra do banco)
    const rules = (await query<{ pattern: string; category: string; movement_class: string }>(`SELECT pattern, category, movement_class FROM public.category_rules WHERE user_id=$1`, [uid])).rows
      .map((r) => ({ pattern: r.pattern, category: r.category, movementClass: r.movement_class as "expense" }));
    const next = classify("PIX ENVIADO Sprbt Interactive ***071", "expense", { userRules: rules });
    check(next.category === "Lazer" && next.source === "user_rule", "regra aprendida classifica o próximo lançamento igual → Lazer");
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do REVIEW E2E FALHARAM`); process.exit(1); }
  console.log("\nREVIEW E2E (fila agrupada, lote, regra aprendida, invariância): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
