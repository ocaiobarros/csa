import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, query, withTransaction, isUniqueViolation } from "../db";
import { requireAdmin } from "../auth/middleware";
import { getPricing, setPricing, netPerSale, getOperatorPhone, setOperatorPhone, getOpsConfig, setOpsConfig, getSetting } from "../lib/settings";
import { queueStuckSummary } from "../workers/queues";
import { getAiRuntime, aiConfigStatus, setAiConfig, setAiKeys, testProviderKey, providerConfigured, type AiProvider } from "../ai/runtime";
import { resendWelcomeMessage } from "../lib/welcome";
import { hashPassword } from "../auth/password";
import { normalizeBRPhone } from "../lib/phone";
import { config } from "../config";
import { normalizeCpf } from "../lib/cpf";
import { titleCaseName, normalizeEmail } from "../lib/names";
import { localTodayISO } from "../lib/time";
import { logSystem } from "../lib/syslog";
import { deleteAllUserDocuments } from "../lib/storage";

// Substitui a Edge Function admin-stats. Mesma autorização (papel admin).
export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAdmin);

  // Configurações de preço/taxa + prévia do líquido (para o painel financeiro).
  app.get("/api/admin/settings", async (_req, reply) => {
    const pricing = await getPricing();
    return reply.send({ ...pricing, net_per_sale: netPerSale(pricing) });
  });

  app.patch("/api/admin/settings", async (req, reply) => {
    const schema = z.object({
      price: z.number().positive().max(100000).optional(),
      feePercent: z.number().min(0).max(100).optional(),
      feeFixed: z.number().min(0).max(100000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Valores inválidos" });
    const pricing = await setPricing(parsed.data);
    return reply.send({ ...pricing, net_per_sale: netPerSale(pricing) });
  });

  // Telefone que recebe os alertas de saúde do sistema (watchdog + resumo de
  // falhas). Fallback para a env OPERATOR_PHONE enquanto o setting não foi salvo.
  app.get("/api/admin/operator-phone", async (_req, reply) => {
    const phone = (await getOperatorPhone()) || config.operatorPhone;
    return reply.send({ phone });
  });

  app.patch("/api/admin/operator-phone", async (req, reply) => {
    const parsed = z.object({ phone: z.string() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Valor inválido" });
    const raw = parsed.data.phone.trim();
    if (raw === "") {
      await setOperatorPhone("");
      return reply.send({ phone: "" });
    }
    const phone = normalizeBRPhone(raw);
    if (!phone) return reply.code(400).send({ error: "Telefone inválido" });
    await setOperatorPhone(phone);
    return reply.send({ phone });
  });

  app.get("/api/admin/stats", async (_req, reply) => {
    const [subscription, churn, health] = await Promise.all([
      one("SELECT * FROM public.subscription_stats"),
      one("SELECT * FROM public.churn_stats"),
      query(
        `SELECT service_name, last_ping, metadata,
                (last_ping > now() - interval '15 minutes') AS online
         FROM public.system_health ORDER BY service_name`,
      ),
    ]);
    return reply.send({
      subscription_stats: subscription,
      churn_stats: churn,
      system_health: health.rows,
    });
  });

  // Lista de usuários com filtro por status do plano e BUSCA ÚNICA que varre
  // nome, e-mail, telefone e CPF (com ou sem máscara).
  app.get("/api/admin/users", async (req, reply) => {
    const q = (req.query as { q?: string; status?: string }) || {};
    // Contas administradoras não são clientes — nunca aparecem na lista.
    const conds: string[] = ["NOT public.has_role(u.id, 'admin')"];
    const params: unknown[] = [];

    const status = q.status;
    const STATUSES = ["active", "trial", "past_due", "inactive"];
    if (status && STATUSES.includes(status)) {
      params.push(status);
      conds.push(`p.subscription_status = $${params.length}`);
    }

    const term = (q.q || "").trim();
    if (term) {
      // Busca geral: nome/email/telefone por texto; CPF comparando só dígitos.
      const digits = term.replace(/\D/g, "");
      params.push(`%${term}%`);
      const like = `$${params.length}`;
      let cpfCond = "";
      if (digits) {
        params.push(`%${digits}%`);
        cpfCond = ` OR p.cpf ILIKE $${params.length} OR regexp_replace(COALESCE(p.phone_number,''),'\\D','','g') ILIKE $${params.length}`;
      }
      conds.push(
        `(p.full_name ILIKE ${like} OR u.email ILIKE ${like} OR p.phone_number ILIKE ${like} OR p.cpf ILIKE ${like}${cpfCond})`,
      );
    }

    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

    // Paginação: limit/offset + total (para "carregar mais" e "exibindo N de X").
    const limit = Math.min(200, Math.max(1, parseInt((q as { limit?: string }).limit || "50", 10) || 50));
    const offset = Math.max(0, parseInt((q as { offset?: string }).offset || "0", 10) || 0);
    const grace = (await getOpsConfig()).grace_days;

    const totalRow = await one<{ n: string }>(
      `SELECT count(*)::int AS n FROM public.users u JOIN public.profiles p ON p.id = u.id ${where}`,
      params,
    );
    const rowsParams = [...params, grace, limit, offset];
    const gi = params.length + 1, li = params.length + 2, oi = params.length + 3;
    const { rows } = await query(
      `SELECT u.id, u.email, p.full_name, p.phone_number, p.cpf,
              to_char(p.birth_date,'YYYY-MM-DD') AS birth_date,
              p.subscription_status,
              to_char(p.next_billing_date,'YYYY-MM-DD') AS next_billing_date,
              (p.next_billing_date - CURRENT_DATE) AS days_to_expiry,
              ((p.next_billing_date + ($${gi} || ' days')::interval)::date - CURRENT_DATE) AS days_to_deletion,
              u.created_at
       FROM public.users u
       JOIN public.profiles p ON p.id = u.id
       ${where}
       ORDER BY p.subscription_status = 'active' DESC, u.created_at DESC
       LIMIT $${li} OFFSET $${oi}`,
      rowsParams,
    );
    // Normaliza a exibição: nome em Title Case, e-mail minúsculo — independente
    // de como o usuário digitou (cobre também registros antigos).
    const users = rows.map((u) => ({
      ...u,
      full_name: titleCaseName(u.full_name as string | null),
      email: normalizeEmail(u.email as string | null),
    }));
    return reply.send({ users, total: Number(totalRow?.n ?? 0) });
  });

  // Aniversariantes de um mês (1–12) — base do relatório PDF.
  app.get("/api/admin/birthdays", async (req, reply) => {
    const raw = (req.query as { month?: string }).month;
    const month = parseInt(raw || "", 10);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return reply.code(400).send({ error: "Informe o mês (1 a 12)." });
    }
    const { rows } = await query(
      `SELECT p.full_name, to_char(p.birth_date,'YYYY-MM-DD') AS birth_date,
              p.phone_number, u.email, p.subscription_status,
              EXTRACT(DAY FROM p.birth_date)::int AS day
       FROM public.profiles p
       JOIN public.users u ON u.id = p.id
       WHERE p.birth_date IS NOT NULL AND EXTRACT(MONTH FROM p.birth_date) = $1
       ORDER BY EXTRACT(DAY FROM p.birth_date), p.full_name`,
      [month],
    );
    return reply.send({ month, birthdays: rows });
  });

  // Tentativas suspeitas (prompt-injection / abuso da IA) — só ameaças reais,
  // sinalizadas pelo detector conservador no router.
  app.get("/api/admin/security", async (_req, reply) => {
    const { rows } = await query(
      `SELECT id, message, metadata, user_id, created_at
       FROM public.system_logs
       WHERE source = 'security'
       ORDER BY created_at DESC LIMIT 100`,
    );
    return reply.send({ events: rows });
  });

  // Cadastro manual de usuário pelo admin. CPF/telefone/nascimento opcionais;
  // pode já criar com plano ativo por N dias de vigência.
  const createUserSchema = z.object({
    email: z.string().email().max(255),
    password: z.string().min(8).max(200),
    full_name: z.string().trim().min(1).max(120),
    phone_number: z.string().trim().max(20).optional(),
    cpf: z.string().trim().max(14).optional(),
    birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    plan: z.enum(["trial", "active"]).default("trial"),
    plan_days: z.number().int().min(1).max(3650).default(30),
  });

  app.post("/api/admin/users", async (req, reply) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const d = parsed.data;

    let phone: string | null = null;
    if (d.phone_number) {
      phone = normalizeBRPhone(d.phone_number);
      if (!phone) return reply.code(400).send({ error: "Número de WhatsApp inválido." });
    }
    let cpf: string | null = null;
    if (d.cpf) {
      cpf = normalizeCpf(d.cpf);
      if (!cpf) return reply.code(400).send({ error: "CPF inválido." });
    }

    const passwordHash = await hashPassword(d.password);
    // Vigência quando já entra pago: hoje + plan_days.
    const nextBilling = d.plan === "active" ? localTodayISO() : null;

    try {
      const user = await withTransaction(async (client) => {
        const u = await client.query<{ id: string; email: string }>(
          "INSERT INTO public.users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
          [d.email.toLowerCase(), passwordHash],
        );
        const userId = u.rows[0].id;
        await client.query(
          `INSERT INTO public.profiles (id, full_name, phone_number, cpf, birth_date, subscription_status, next_billing_date, is_courtesy)
           VALUES ($1, $2, $3, $4, $5, $6,
                   CASE WHEN $7::date IS NULL THEN NULL ELSE ($7::date + ($8 || ' days')::interval)::date END, $9)`,
          // TM-021: ativo criado na mão = cortesia (não é receita recebida).
          [userId, d.full_name, phone, cpf, d.birth_date ?? null, d.plan, nextBilling, String(d.plan_days), d.plan === "active"],
        );
        return { id: userId, email: u.rows[0].email };
      });
      await logSystem("admin", "info", "Usuário criado manualmente", { email: d.email, plan: d.plan, actor: req.authUser!.id }, user.id);
      return reply.code(201).send({ user });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return reply.code(409).send({ error: "E-mail, CPF ou telefone já cadastrado" });
      }
      req.log.error({ err }, "Falha ao criar usuário (admin)");
      return reply.code(500).send({ error: "Erro ao criar usuário" });
    }
  });

  // Troca de senha de um usuário pelo admin.
  app.post("/api/admin/users/:id/password", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const body = z.object({ password: z.string().min(8).max(200) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Senha deve ter ao menos 8 caracteres." });

    const passwordHash = await hashPassword(body.data.password);
    const updated = await one<{ id: string }>(
      "UPDATE public.users SET password_hash = $2, password_changed_at = now() WHERE id = $1 RETURNING id",
      [id.data, passwordHash],
    );
    if (!updated) return reply.code(404).send({ error: "Usuário não encontrado" });
    await logSystem("admin", "warn", "Senha de usuário trocada pelo admin", { actor: req.authUser!.id }, id.data);
    return reply.send({ ok: true });
  });

  // Edita os dados/plano de um usuário.
  const editUserSchema = z.object({
    full_name: z.string().trim().min(1).max(120).optional(),
    phone_number: z.string().trim().max(20).nullable().optional(),
    cpf: z.string().trim().max(14).nullable().optional(),
    birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    subscription_status: z.enum(["trial", "active", "past_due", "inactive"]).optional(),
    next_billing_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  });

  app.patch("/api/admin/users/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const parsed = editUserSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });

    const fields = parsed.data as Record<string, unknown>;
    if (typeof fields.phone_number === "string") {
      const norm = normalizeBRPhone(fields.phone_number);
      if (!norm) return reply.code(400).send({ error: "Telefone inválido." });
      fields.phone_number = norm;
    }
    if (typeof fields.cpf === "string") {
      const cpf = normalizeCpf(fields.cpf);
      if (!cpf) return reply.code(400).send({ error: "CPF inválido." });
      fields.cpf = cpf;
    }
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });

    const sets: string[] = [];
    const params: unknown[] = [];
    for (const k of keys) {
      params.push(fields[k]);
      sets.push(`${k} = $${params.length}`);
    }
    params.push(id.data);
    try {
      const row = await one(
        `UPDATE public.profiles SET ${sets.join(", ")}
         WHERE id = $${params.length}
         RETURNING id, full_name, phone_number, cpf,
                   to_char(birth_date,'YYYY-MM-DD') AS birth_date,
                   subscription_status,
                   to_char(next_billing_date,'YYYY-MM-DD') AS next_billing_date`,
        params,
      );
      if (!row) return reply.code(404).send({ error: "Usuário não encontrado" });
      await logSystem("admin", "info", "Usuário editado pelo admin", { fields: keys, actor: req.authUser!.id }, id.data);
      return reply.send({ user: row });
    } catch (err) {
      if (isUniqueViolation(err)) return reply.code(409).send({ error: "CPF ou telefone já utilizado por outra conta" });
      throw err;
    }
  });

  // Exclui um usuário (login + perfil + dados + arquivos). Irreversível.
  app.delete("/api/admin/users/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    if (id.data === req.authUser!.id) {
      return reply.code(400).send({ error: "Você não pode excluir a própria conta administradora." });
    }
    const exists = await one<{ id: string }>("SELECT id FROM public.users WHERE id = $1", [id.data]);
    if (!exists) return reply.code(404).send({ error: "Usuário não encontrado" });
    try { deleteAllUserDocuments(id.data); } catch { /* best-effort */ }
    await query("DELETE FROM public.users WHERE id = $1", [id.data]); // CASCADE remove o resto
    await logSystem("admin", "warn", "Usuário excluído pelo admin", { actor: req.authUser!.id }, id.data);
    return reply.send({ ok: true });
  });

  // Logs recentes (paginado: limit/offset + total).
  app.get("/api/admin/logs", async (req, reply) => {
    const q = req.query as { level?: string; limit?: string; offset?: string };
    const conds: string[] = [];
    const params: unknown[] = [];
    if (q.level && ["info", "warn", "error"].includes(q.level)) {
      params.push(q.level);
      conds.push(`level = $${params.length}`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, parseInt(q.limit || "50", 10) || 50));
    const offset = Math.max(0, parseInt(q.offset || "0", 10) || 0);
    const totalRow = await one<{ n: string }>(`SELECT count(*)::int AS n FROM public.system_logs ${where}`, params);
    const { rows } = await query(
      `SELECT id, level, source, message, metadata, user_id, created_at
       FROM public.system_logs ${where}
       ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return reply.send({ logs: rows, total: Number(totalRow?.n ?? 0) });
  });

  // Pagamentos (payment_orders do Mercado Pago) — paginado + resumo do mês.
  app.get("/api/admin/payments", async (req, reply) => {
    const q = req.query as { limit?: string; offset?: string };
    const limit = Math.min(200, Math.max(1, parseInt(q.limit || "50", 10) || 50));
    const offset = Math.max(0, parseInt(q.offset || "0", 10) || 0);
    const [recent, summary, totalRow] = await Promise.all([
      query(
        `SELECT po.id, po.amount, po.currency, po.status, po.payment_method,
                po.mp_payment_id, po.created_at, po.approved_at,
                u.email, p.full_name
         FROM public.payment_orders po
         JOIN public.users u ON u.id = po.user_id
         LEFT JOIN public.profiles p ON p.id = po.user_id
         ORDER BY po.created_at DESC LIMIT $1 OFFSET $2`,
        [limit, offset],
      ),
      one(
        // TM-021: receita = SÓ Mercado Pago (conciliável). Manual (PIX na mão) é
        // separado; não somar com o recebido pela plataforma.
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE status='approved' AND provider='mercadopago'
             AND date_trunc('month', COALESCE(approved_at, created_at)) = date_trunc('month', now())), 0) AS revenue_month,
           COALESCE(SUM(amount) FILTER (WHERE status='approved' AND provider='manual'
             AND date_trunc('month', COALESCE(approved_at, created_at)) = date_trunc('month', now())), 0) AS manual_month,
           COUNT(*) FILTER (WHERE status='approved'
             AND date_trunc('month', COALESCE(approved_at, created_at)) = date_trunc('month', now())) AS approved_month,
           COUNT(*) FILTER (WHERE status <> 'approved'
             AND created_at > now() - interval '30 days') AS pending_failed_30d
         FROM public.payment_orders`,
      ),
      one<{ n: string }>("SELECT count(*)::int AS n FROM public.payment_orders"),
    ]);
    return reply.send({ payments: recent.rows, summary, total: Number(totalRow?.n ?? 0) });
  });

  // Auditoria de consentimento de cookies (LGPD): lista os registros + resumo de
  // opt-in. Somente leitura; requireAdmin já aplicado no hook do plugin.
  app.get("/api/admin/consent-logs", async (req, reply) => {
    const q = req.query as { limit?: string; offset?: string };
    const limit = Math.min(500, Math.max(1, parseInt(q.limit || "100", 10) || 100));
    const offset = Math.max(0, parseInt(q.offset || "0", 10) || 0);
    const [rows, summary, totalRow] = await Promise.all([
      query(
        `SELECT cl.id, cl.created_at, cl.anon_id, cl.policy_version, cl.choices, cl.ip, cl.user_agent, u.email
         FROM public.consent_logs cl
         LEFT JOIN public.users u ON u.id = cl.user_id
         ORDER BY cl.created_at DESC LIMIT $1 OFFSET $2`,
        [limit, offset],
      ),
      one(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE (choices->>'analytics')::boolean)::int AS analytics_yes,
                COUNT(*) FILTER (WHERE (choices->>'marketing')::boolean)::int AS marketing_yes,
                COUNT(*) FILTER (WHERE created_at > now() - interval '30 days')::int AS last_30d
         FROM public.consent_logs`,
      ),
      one<{ n: string }>("SELECT count(*)::int AS n FROM public.consent_logs"),
    ]);
    return reply.send({ rows: rows.rows, summary, total: Number(totalRow?.n ?? 0) });
  });

  // Resumo de analytics (Plausible auto-hospedado). A key fica em app_settings;
  // o backend chama a Stats API local (sem expor a key ao frontend).
  app.get("/api/admin/analytics", async (_req, reply) => {
    const key = await getSetting<string>("plausible_api_key");
    if (!key) return reply.send({ configured: false });
    const BASE = process.env.PLAUSIBLE_API_BASE || "http://127.0.0.1:8000";
    const SITE = process.env.PLAUSIBLE_SITE_ID || "";
    const METRICS = "visitors,pageviews,visits,bounce_rate,visit_duration";
    const url = (path: string) => `${BASE}/api/v1/stats/${path}&site_id=${encodeURIComponent(SITE)}`;
    const get = async (path: string) => {
      const r = await fetch(url(path), { headers: { Authorization: `Bearer ${key}` } });
      if (!r.ok) throw new Error(`plausible ${r.status}`);
      return r.json() as Promise<{ results: unknown }>;
    };
    // Os períodos "7d"/"30d" do Plausible terminam ONTEM (não incluem hoje).
    // Para os cards refletirem o dia corrente usamos range custom terminando hoje.
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return fmt(d); };
    const today0 = fmt(new Date());
    const range = (n: number) => `date=${daysAgo(n)},${today0}`;
    try {
      const [today, d7, d30, series, pages, sources] = await Promise.all([
        get(`aggregate?period=day&metrics=${METRICS}`),
        get(`aggregate?period=custom&${range(6)}&metrics=${METRICS}`),
        get(`aggregate?period=custom&${range(29)}&metrics=${METRICS}`),
        get(`timeseries?period=custom&${range(29)}&metrics=visitors`),
        get(`breakdown?property=event:page&period=custom&${range(29)}&metrics=visitors&limit=8`),
        get(`breakdown?property=visit:source&period=custom&${range(29)}&metrics=visitors&limit=6`),
      ]);
      return reply.send({
        configured: true,
        today: today.results, last7: d7.results, last30: d30.results,
        series: series.results, topPages: pages.results, topSources: sources.results,
      });
    } catch (err) {
      await logSystem("admin", "warn", "Falha ao consultar Plausible", { error: (err as Error).message });
      return reply.code(502).send({ configured: true, error: "Não consegui consultar o Plausible agora." });
    }
  });

  // Tendência de receita: soma aprovada por mês (payment_orders), últimos N meses,
  // com meses sem pagamento zerados (generate_series) para o gráfico não ter buracos.
  app.get("/api/admin/revenue-trend", async (req, reply) => {
    const raw = parseInt((req.query as { months?: string }).months || "12", 10);
    const months = Math.min(24, Math.max(1, Number.isFinite(raw) ? raw : 12));
    const { rows } = await query(
      `WITH ms AS (
         SELECT date_trunc('month', now()) - (n || ' months')::interval AS m
         FROM generate_series($1::int - 1, 0, -1) AS n
       )
       SELECT to_char(ms.m, 'YYYY-MM') AS month,
              COALESCE(SUM(po.amount), 0)::float AS revenue,
              COUNT(po.id)::int AS count
       FROM ms
       LEFT JOIN public.payment_orders po
         ON po.status = 'approved' AND po.provider = 'mercadopago'
        AND date_trunc('month', COALESCE(po.approved_at, po.created_at)) = ms.m
       GROUP BY ms.m
       ORDER BY ms.m ASC`,
      [months],
    );
    return reply.send({ trend: rows });
  });

  // Saúde das filas: contagem por status + últimas falhas + resumo de travamento.
  app.get("/api/admin/queues", async (_req, reply) => {
    const [rem, tx, txFails, stuck] = await Promise.all([
      query("SELECT status, count(*)::int AS n FROM public.reminder_queue GROUP BY status"),
      query("SELECT status, count(*)::int AS n FROM public.transaction_queue GROUP BY status"),
      query(
        `SELECT id, status, attempts, max_attempts, last_error, updated_at
         FROM public.transaction_queue
         WHERE last_error IS NOT NULL AND status <> 'done'
         ORDER BY updated_at DESC LIMIT 10`,
      ),
      queueStuckSummary(),
    ]);
    return reply.send({ reminder: rem.rows, transaction: tx.rows, transaction_failures: txFails.rows, stuck });
  });

  // Reprocessa itens travados: dead-letters voltam para 'pending'. A idempotency_key
  // da fila de transações impede lançamento duplicado (o worker faz replay seguro).
  app.post("/api/admin/queues/reprocess", async (req, reply) => {
    const [tx, rem] = await Promise.all([
      query("UPDATE public.transaction_queue SET status='pending', attempts=0, next_attempt_at=now(), locked_at=NULL, last_error=NULL WHERE status='failed' RETURNING id"),
      query("UPDATE public.reminder_queue SET status='pending', attempts=0, next_attempt_at=now() WHERE status='failed' RETURNING id"),
    ]);
    const result = { transactions: tx.rowCount ?? 0, reminders: rem.rowCount ?? 0 };
    await logSystem("admin", "warn", "Filas reprocessadas pelo admin", { ...result, actor: req.authUser!.id });
    return reply.send(result);
  });

  // ---------- Detalhe / raio-x de um usuário ----------
  app.get("/api/admin/users/:id/detail", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const uid = id.data;
    const [profile, counts, txs, payments, subs, activity] = await Promise.all([
      one(`SELECT u.email, p.full_name, p.phone_number, p.cpf,
                  to_char(p.birth_date,'YYYY-MM-DD') AS birth_date, p.subscription_status,
                  to_char(p.next_billing_date,'YYYY-MM-DD') AS next_billing_date, p.wa_jid, u.created_at
           FROM public.users u JOIN public.profiles p ON p.id=u.id WHERE u.id=$1`, [uid]),
      one(`SELECT
             (SELECT count(*)::int FROM public.transactions WHERE user_id=$1) AS transactions,
             (SELECT count(*)::int FROM public.tasks WHERE user_id=$1 AND status<>'done') AS open_tasks,
             (SELECT count(*)::int FROM public.charges WHERE user_id=$1 AND status='open') AS open_charges,
             (SELECT count(*)::int FROM public.documents WHERE user_id=$1) AS documents`, [uid]),
      query(`SELECT id, type, category, amount, description,
                    to_char(transaction_date,'YYYY-MM-DD') AS transaction_date, status, created_at
             FROM public.transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [uid]),
      query(`SELECT id, amount, status, payment_method, created_at, approved_at
             FROM public.payment_orders WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [uid]),
      query(`SELECT event_type, amount, status, created_at
             FROM public.subscription_history WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [uid]),
      one<{ last_conversation: string | null }>(`SELECT max(updated_at) AS last_conversation FROM public.conversation_state WHERE user_id=$1`, [uid]),
    ]);
    if (!profile) return reply.code(404).send({ error: "Usuário não encontrado" });
    return reply.send({
      profile, counts, transactions: txs.rows, payments: payments.rows,
      subscription_history: subs.rows, last_conversation: activity?.last_conversation ?? null,
    });
  });

  // Exporta TODOS os dados de um usuário (portabilidade LGPD) como JSON de download.
  app.get("/api/admin/users/:id/export", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const uid = id.data;
    const profile = await one(`SELECT u.email, u.created_at AS user_created_at, p.*
                               FROM public.users u JOIN public.profiles p ON p.id=u.id WHERE u.id=$1`, [uid]);
    if (!profile) return reply.code(404).send({ error: "Usuário não encontrado" });
    const [tx, tasks, charges, docs, pays, subs] = await Promise.all([
      query("SELECT * FROM public.transactions WHERE user_id=$1 ORDER BY created_at", [uid]),
      query("SELECT * FROM public.tasks WHERE user_id=$1 ORDER BY created_at", [uid]),
      query("SELECT * FROM public.charges WHERE user_id=$1 ORDER BY created_at", [uid]),
      query("SELECT id, filename, mime, size, source, created_at FROM public.documents WHERE user_id=$1 ORDER BY created_at", [uid]),
      query("SELECT * FROM public.payment_orders WHERE user_id=$1 ORDER BY created_at", [uid]),
      query("SELECT * FROM public.subscription_history WHERE user_id=$1 ORDER BY created_at", [uid]),
    ]);
    await logSystem("admin", "info", "Dados do usuário exportados (LGPD)", { actor: req.authUser!.id }, uid);
    reply.header("Content-Disposition", `attachment; filename="usuario-${uid}.json"`);
    return reply.send({
      exported_at: new Date().toISOString(), profile,
      transactions: tx.rows, tasks: tasks.rows, charges: charges.rows,
      documents: docs.rows, payments: pays.rows, subscription_history: subs.rows,
    });
  });

  // ---------- Ações manuais de assinatura ----------
  // Estende a vigência N dias (a partir do maior entre hoje e a vigência atual).
  app.post("/api/admin/users/:id/extend", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const body = z.object({ days: z.number().int().min(1).max(3650) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe days (1 a 3650)" });
    const row = await one<{ next_billing_date: string }>(
      `UPDATE public.profiles
          SET subscription_status='active', is_courtesy=true,
              next_billing_date=(GREATEST(COALESCE(next_billing_date, CURRENT_DATE), CURRENT_DATE) + ($2 || ' days')::interval)::date
        WHERE id=$1
        RETURNING to_char(next_billing_date,'YYYY-MM-DD') AS next_billing_date`,
      [id.data, String(body.data.days)],
    );
    if (!row) return reply.code(404).send({ error: "Usuário não encontrado" });
    await logSystem("admin", "info", "Vigência estendida pelo admin", { days: body.data.days, actor: req.authUser!.id }, id.data);
    return reply.send(row);
  });

  // Registra um pagamento manual (PIX na mão): cria o payment_order aprovado,
  // o histórico e estende a vigência. A idempotency_key evita conflito de unique.
  app.post("/api/admin/users/:id/register-payment", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const body = z.object({
      amount: z.number().positive().max(100000),
      method: z.string().trim().max(30).optional(),
      days: z.number().int().min(1).max(3650).default(30),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe amount (>0) e days" });
    const { amount, method, days } = body.data;
    const exists = await one<{ id: string }>("SELECT id FROM public.profiles WHERE id=$1", [id.data]);
    if (!exists) return reply.code(404).send({ error: "Usuário não encontrado" });
    const row = await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO public.payment_orders (user_id, amount, currency, provider, payment_method, status, approved_at, idempotency_key)
         VALUES ($1,$2,'BRL','manual',$3,'approved', now(), 'manual-'||gen_random_uuid())`,
        [id.data, amount, method || "manual"],
      );
      await client.query(
        `INSERT INTO public.subscription_history (user_id, event_type, amount, status) VALUES ($1,'manual_payment',$2,'approved')`,
        [id.data, amount],
      );
      const r = await client.query<{ next_billing_date: string }>(
        `UPDATE public.profiles
            SET subscription_status='active', is_courtesy=false,
                next_billing_date=(GREATEST(COALESCE(next_billing_date, CURRENT_DATE), CURRENT_DATE) + ($2 || ' days')::interval)::date
          WHERE id=$1 RETURNING to_char(next_billing_date,'YYYY-MM-DD') AS next_billing_date`,
        [id.data, String(days)],
      );
      return r.rows[0];
    });
    await logSystem("admin", "warn", "Pagamento manual registrado pelo admin", { amount, days, actor: req.authUser!.id }, id.data);
    return reply.send({ ok: true, next_billing_date: row?.next_billing_date });
  });

  // Reenvia a mensagem de boas-vindas (zera a trava welcome_sent_at).
  app.post("/api/admin/users/:id/resend-welcome", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const ok = await resendWelcomeMessage(id.data);
    await logSystem("admin", "info", "Boas-vindas reenviada pelo admin", { ok, actor: req.authUser!.id }, id.data);
    return reply.send({ ok });
  });

  // ---------- Crescimento de usuários (novos por mês) ----------
  app.get("/api/admin/user-growth", async (req, reply) => {
    const raw = parseInt((req.query as { months?: string }).months || "12", 10);
    const months = Math.min(24, Math.max(1, Number.isFinite(raw) ? raw : 12));
    const { rows } = await query(
      `WITH ms AS (SELECT date_trunc('month', now()) - (n || ' months')::interval AS m
                   FROM generate_series($1::int - 1, 0, -1) AS n)
       SELECT to_char(ms.m,'YYYY-MM') AS month, COUNT(u.id)::int AS count
       FROM ms
       LEFT JOIN public.users u ON date_trunc('month', u.created_at)=ms.m AND NOT public.has_role(u.id,'admin')
       GROUP BY ms.m ORDER BY ms.m ASC`,
      [months],
    );
    return reply.send({ trend: rows });
  });

  // ---------- Uso do bot (WhatsApp) e saúde da IA ----------
  app.get("/api/admin/bot-usage", async (_req, reply) => {
    const [daily, intents, totals] = await Promise.all([
      query(`SELECT to_char(date_trunc('day', created_at),'YYYY-MM-DD') AS day, count(*)::int AS n
             FROM public.system_logs
             WHERE source='whatsapp-router' AND message='Roteado' AND created_at > now() - interval '14 days'
             GROUP BY 1 ORDER BY 1 ASC`),
      query(`SELECT COALESCE(metadata->>'route','?') AS route, count(*)::int AS n
             FROM public.system_logs
             WHERE source='whatsapp-router' AND message='Roteado' AND created_at > now() - interval '30 days'
             GROUP BY 1 ORDER BY n DESC`),
      one(`SELECT
             count(*) FILTER (WHERE message='Roteado')::int AS routed_30d,
             count(*) FILTER (WHERE message='Roteado' AND metadata->>'route'='fallback')::int AS fallback_30d,
             count(*) FILTER (WHERE (metadata->>'ai_normalized')::boolean)::int AS ai_normalized_30d,
             count(*) FILTER (WHERE (metadata->>'ai_transcription')::boolean)::int AS ai_transcription_30d,
             count(*) FILTER (WHERE message='Perfil não encontrado')::int AS unknown_30d
           FROM public.system_logs
           WHERE source='whatsapp-router' AND created_at > now() - interval '30 days'`),
    ]);
    const rt = await getAiRuntime();
    return reply.send({ daily: daily.rows, intents: intents.rows, totals, ai: { enabled: rt.enabled, provider: rt.provider, model: rt.model } });
  });

  // ---------- Config de IA (provedor / modelo / liga-desliga / chaves) ----------
  // As chaves podem vir do painel (salvas em app_settings, com prioridade) ou do
  // env (fallback). Este endpoint NUNCA devolve o valor da chave — só o status.
  app.get("/api/admin/ai-config", async (_req, reply) => reply.send(await aiConfigStatus()));
  app.patch("/api/admin/ai-config", async (req, reply) => {
    const parsed = z.object({
      enabled: z.boolean().optional(),
      provider: z.enum(["gemini", "alternativa"]).optional(),
      model: z.string().trim().max(80).optional(),
      // Chave por provedor: valor define; "" limpa (volta pro env); ausente = não mexe.
      gemini_key: z.string().trim().max(400).optional(),
      alternativa_key: z.string().trim().max(400).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Valores inválidos" });
    const { gemini_key, alternativa_key, ...cfg } = parsed.data;

    // 1) Testa automaticamente cada chave NOVA (não-vazia) no provedor antes de
    // gravar. Só bloqueia se for definitivamente inválida (401/403); timeout, 429
    // e falha de conexão não travam (a chave pode estar certa e o provedor fora).
    for (const [prov, key] of [["gemini", gemini_key], ["alternativa", alternativa_key]] as const) {
      if (key) {
        const t = await testProviderKey(prov, key);
        if (t.invalid) return reply.code(400).send({ error: `Chave do ${prov} rejeitada pelo provedor: ${t.error}` });
      }
    }

    // 2) Salva as chaves — assim a validação de "ligar" já enxerga a nova chave.
    if (gemini_key !== undefined || alternativa_key !== undefined) {
      await setAiKeys({ gemini: gemini_key, alternativa: alternativa_key });
    }

    // 3) Ligar / trocar de provedor exige que o provedor-alvo tenha chave (painel ou env).
    const status = await aiConfigStatus();
    const target = (cfg.provider ?? status.provider) as AiProvider;
    const willEnable = cfg.enabled ?? status.enabled;
    if (willEnable && !(await providerConfigured(target))) {
      return reply.code(400).send({ error: `O provedor ${target} não tem chave configurada. Cole a API key do ${target} e salve.` });
    }
    if (Object.keys(cfg).length) await setAiConfig(cfg);

    // Log SEM o valor da chave — só se foi definida/limpa.
    await logSystem("admin", "info", "Config de IA alterada", {
      ...cfg,
      gemini_key: gemini_key === undefined ? undefined : gemini_key ? "definida" : "limpa",
      alternativa_key: alternativa_key === undefined ? undefined : alternativa_key ? "definida" : "limpa",
      actor: req.authUser!.id,
    });
    return reply.send(await aiConfigStatus());
  });

  // Testa uma chave contra o provedor (GET /models). Aceita a chave colada (ainda
  // não salva) ou, em branco, testa a chave ativa (painel → env). Não loga o valor.
  app.post("/api/admin/ai-config/test", async (req, reply) => {
    const parsed = z.object({
      provider: z.enum(["gemini", "alternativa"]),
      key: z.string().trim().max(400).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: "Parâmetros inválidos" });
    const result = await testProviderKey(parsed.data.provider, parsed.data.key);
    await logSystem("admin", "info", "Teste de chave de IA", { provider: parsed.data.provider, ok: result.ok, actor: req.authUser!.id });
    return reply.send(result);
  });

  // ---------- Rate limit (flood) ----------
  app.get("/api/admin/rate-limits", async (_req, reply) => {
    const { rows } = await query(
      `SELECT identifier, count(*)::int AS hits, max(created_at) AS last_hit
       FROM public.rate_limit_log WHERE created_at > now() - interval '1 hour'
       GROUP BY identifier ORDER BY hits DESC LIMIT 50`,
    );
    return reply.send({ rate_limits: rows });
  });
  app.post("/api/admin/rate-limits/clear", async (req, reply) => {
    const body = z.object({ identifier: z.string().min(1).max(120) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe identifier" });
    const r = await query("DELETE FROM public.rate_limit_log WHERE identifier=$1", [body.data.identifier]);
    await logSystem("admin", "info", "Rate limit limpo pelo admin", { identifier: body.data.identifier, actor: req.authUser!.id });
    return reply.send({ cleared: r.rowCount ?? 0 });
  });

  // ---------- Config operacional (trial / carência) ----------
  app.get("/api/admin/ops-config", async (_req, reply) => reply.send(await getOpsConfig()));
  app.patch("/api/admin/ops-config", async (req, reply) => {
    const parsed = z.object({
      trial_days: z.number().int().min(1).max(3650).optional(),
      grace_days: z.number().int().min(0).max(3650).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Valores inválidos" });
    const cfg = await setOpsConfig(parsed.data);
    await logSystem("admin", "info", "Config operacional alterada", { ...parsed.data, actor: req.authUser!.id });
    return reply.send(cfg);
  });
}
