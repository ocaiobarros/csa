import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one, pool } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { localTodayISO } from "../lib/time";
import { ensureInvoice } from "../lib/invoices";
import { syncInvoiceReminders } from "../lib/reminders";
import { cardLimitAlert } from "../whatsapp/cards";

const createSchema = z.object({
  type: z.enum(["income", "expense"]),
  category: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).optional(),
  amount: z.number().positive().max(1_000_000_000),
  transaction_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(["realized", "planned"]).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  card_id: z.string().uuid().nullable().optional(),
  account_id: z.string().uuid().nullable().optional(),
});

const updateSchema = createSchema.partial().extend({
  movement_class: z.enum(["expense", "income", "transfer", "needs_review"]).optional(),
});

const listSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  type: z.enum(["income", "expense"]).optional(),
  status: z.enum(["realized", "planned"]).optional(),
  category: z.string().trim().max(60).optional(),
  account_id: z.string().uuid().optional(),
  card_id: z.string().uuid().optional(),
  movement_class: z.enum(["expense", "income", "transfer", "needs_review"]).optional(),
  overdue: z.enum(["1"]).optional(),                 // só a receber/pagar vencidos
  q: z.string().trim().max(120).optional(),          // busca em descrição/categoria
  limit: z.coerce.number().int().min(1).max(20000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export async function transactionRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  // Escrita (criar/editar/excluir) exige plano ativo; leitura fica livre.
  app.addHook("preHandler", requireActiveForMutations);

  // Lista transações do usuário (sempre filtrado por user_id do JWT).
  app.get("/api/transactions", async (req, reply) => {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "Filtros inválidos" });
    const { from, to, type, status, category, account_id, card_id, movement_class, overdue, q, limit, offset } = parsed.data;

    const conds = ["user_id = $1"];
    const params: unknown[] = [req.authUser!.id];
    const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
    if (from) conds.push(`transaction_date >= ${add(from)}`);
    if (to) conds.push(`transaction_date <= ${add(to)}`);
    if (type) conds.push(`type = ${add(type)}`);
    if (status) conds.push(`status = ${add(status)}`);
    if (category) conds.push(`category = ${add(category)}`);
    if (account_id) conds.push(`account_id = ${add(account_id)}`);
    if (card_id) conds.push(`card_id = ${add(card_id)}`);
    if (movement_class) conds.push(`movement_class = ${add(movement_class)}`);
    if (overdue === "1") conds.push(`status = 'planned' AND due_date IS NOT NULL AND due_date < current_date`);
    if (q) { const p = add(`%${q.toLowerCase()}%`); conds.push(`(lower(coalesce(description,'')) LIKE ${p} OR lower(category) LIKE ${p})`); }

    const where = conds.join(" AND ");
    // Resumo do FILTRO agregado no servidor (não a página visível). Só realizadas contam
    // nos totais; transferências ficam fora de entradas/saídas.
    const agg = await one<{ n: number; income: number; expense: number }>(
      `SELECT count(*)::int n,
              COALESCE(SUM(amount) FILTER (WHERE type='income' AND status<>'planned' AND movement_class IS DISTINCT FROM 'transfer'),0)::float income,
              COALESCE(SUM(amount) FILTER (WHERE type='expense' AND status<>'planned' AND movement_class IS DISTINCT FROM 'transfer'),0)::float expense
         FROM public.transactions WHERE ${where}`, params);
    const lim = add(limit ?? 200);
    const off = add(offset ?? 0);
    const { rows } = await query(
      `SELECT id, type, category, description, amount, transaction_date, status, due_date, source, created_at, card_id, account_id,
              occurred_at, occurred_time_precision, movement_class, category_status,
              (invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.card_invoices ci WHERE ci.id = transactions.invoice_id AND ci.status = 'paid')) AS cash_counted
       FROM public.transactions
       WHERE ${where}
       ORDER BY transaction_date DESC, occurred_at DESC NULLS LAST, id DESC
       LIMIT ${lim} OFFSET ${off}`,
      params,
    );
    return reply.send({
      transactions: rows, total: agg?.n ?? 0,
      summary: { income: agg?.income ?? 0, expense: agg?.expense ?? 0, result: (agg?.income ?? 0) - (agg?.expense ?? 0) },
    });
  });

  // ---------- REVISÃO (Fase 2.5): fila de needs_review agrupada por favorecido ----------
  // Agrupa os pendentes por "chave" (favorecido normalizado extraído da descrição), com
  // contexto: quantidade, soma, tipo predominante e amostra. Permite revisar em lote.
  app.get("/api/transactions/review", async (req, reply) => {
    const uid = req.authUser!.id;
    const groups = await query<{ groupkey: string; n: number; total: number; type: string; sample_id: string; sample_desc: string; has_doc: boolean; ai_category: string | null; ids: string[] }>(
      `WITH pend AS (
         SELECT id, description, type, amount, document_id, category, category_source,
                lower(regexp_replace(regexp_replace(coalesce(description,''),
                  '^(PIX ENVIADO|PIX RECEBIDO|DEB PIX QR COD DIN|DEB PIX|CRED PIX|DEVOLUCAO PIX RECEBIDO|PAG BOLETO|PAGAMENTO DE BOLETO)\\s*','','i'),
                  '\\s*\\*.*$','','g')) AS groupkey
           FROM public.transactions
          WHERE user_id=$1 AND category_status='needs_review')
       SELECT trim(groupkey) AS groupkey, count(*)::int n, round(sum(amount),2)::float total,
              mode() WITHIN GROUP (ORDER BY type) AS type,
              (array_agg(id ORDER BY amount DESC))[1]::text sample_id,
              (array_agg(description ORDER BY amount DESC))[1] sample_desc,
              bool_or(document_id IS NOT NULL) has_doc,
              mode() WITHIN GROUP (ORDER BY category) FILTER (WHERE category_source='ai_suggested') AS ai_category,
              array_agg(id::text ORDER BY amount DESC) AS ids
         FROM pend GROUP BY trim(groupkey) ORDER BY count(*) DESC, sum(amount) DESC`,
      [uid]);
    const totalPend = groups.rows.reduce((s, g) => s + g.n, 0);
    return reply.send({ total_pending: totalPend, groups: groups.rows });
  });

  // Aplica categoria/classe a um CONJUNTO de lançamentos (revisão em lote). Opcionalmente
  // cria uma REGRA do usuário a partir de um padrão (favorecido) — aprendizado explícito.
  const applySchema = z.object({
    ids: z.array(z.string().uuid()).min(1).max(2000),
    category: z.string().trim().min(1).max(60),
    movement_class: z.enum(["expense", "income", "transfer", "needs_review"]),
    create_rule: z.object({ pattern: z.string().trim().min(2).max(120) }).optional(),
  });
  app.post("/api/transactions/review/apply", async (req, reply) => {
    const parsed = applySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });
    const uid = req.authUser!.id;
    const { ids, category, movement_class, create_rule } = parsed.data;
    const { normalize } = await import("../whatsapp/normalize");

    // estado anterior (auditoria)
    const prev = (await query<{ id: string; category: string; movement_class: string | null }>(
      `SELECT id, category, movement_class FROM public.transactions WHERE user_id=$1 AND id = ANY($2::uuid[])`, [uid, ids])).rows;

    const { rowCount } = await query(
      `UPDATE public.transactions
          SET category=$3, movement_class=$4, category_status='confirmed', category_source='manual', category_confidence=1.0
        WHERE user_id=$1 AND id = ANY($2::uuid[])`, [uid, ids, category, movement_class]);

    for (const p of prev) {
      if (p.category !== category)
        await query(`INSERT INTO public.transaction_audit (transaction_id,user_id,field,old_value,new_value,changed_by) VALUES ($1,$2,'category',$3,$4,'user')`, [p.id, uid, p.category, category]);
      if ((p.movement_class ?? "") !== movement_class)
        await query(`INSERT INTO public.transaction_audit (transaction_id,user_id,field,old_value,new_value,changed_by) VALUES ($1,$2,'movement_class',$3,$4,'user')`, [p.id, uid, p.movement_class, movement_class]);
    }

    let rule = null;
    if (create_rule) {
      const pat = normalize(create_rule.pattern);
      if (pat.length >= 2) {
        rule = await one(
          `INSERT INTO public.category_rules (user_id, pattern, category, movement_class)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (user_id, pattern) DO UPDATE SET category=EXCLUDED.category, movement_class=EXCLUDED.movement_class
           RETURNING id, pattern, category, movement_class`, [uid, pat, category, movement_class]);
      }
    }
    return reply.send({ updated: rowCount, rule });
  });

  // DESFAZER uma confirmação de revisão — devolve os lançamentos à fila (needs_review).
  // Torna a decisão REVERSÍVEL na UI (não recria regra; a regra, se criada, é editável em
  // Categorias). Só afeta os ids do próprio usuário.
  app.post("/api/transactions/review/undo", async (req, reply) => {
    const parsed = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });
    const uid = req.authUser!.id;
    const { rowCount } = await query(
      `UPDATE public.transactions SET category_status='needs_review'
        WHERE user_id=$1 AND id = ANY($2::uuid[])`, [uid, parsed.data.ids]);
    return reply.send({ reverted: rowCount });
  });

  // IA SUGERE categorias para a fila de revisão (sugere e confirma). Não decide: seta
  // a categoria provável + category_source='ai_suggested' e MANTÉM needs_review — o
  // usuário confirma na revisão com 1 toque. Batch (chunks) via Gemini; sem IA → 0.
  app.post("/api/transactions/ai-categorize", async (req, reply) => {
    const uid = req.authUser!.id;
    const pend = (await query<{ id: string; description: string; type: string }>(
      `SELECT id, description, type FROM public.transactions
        WHERE user_id=$1 AND category_status='needs_review' AND COALESCE(description,'') <> ''
          AND category_source IS DISTINCT FROM 'ai_suggested'  -- só o que a IA ainda não sugeriu
        ORDER BY imported_at DESC NULLS LAST, created_at DESC LIMIT 300`, [uid])).rows;
    if (!pend.length) return reply.send({ suggested: 0, pending: 0 });
    const cats = (await query<{ name: string }>(`SELECT name FROM public.categories WHERE user_id=$1`, [uid])).rows.map((c) => c.name);
    const { aiSuggestCategories } = await import("../ai/categorizeAI");
    const suggestions = await aiSuggestCategories(
      pend.map((p) => ({ id: p.id, description: p.description, type: p.type === "income" ? "income" as const : "expense" as const })), cats);
    let n = 0;
    // aplica em lote por categoria sugerida (mantém needs_review; source ai_suggested)
    const byCat = new Map<string, string[]>();
    for (const s of suggestions) (byCat.get(s.category) ?? byCat.set(s.category, []).get(s.category)!).push(s.id);
    for (const [category, ids] of byCat) {
      const r = await query(
        `UPDATE public.transactions SET category=$3, category_source='ai_suggested'
          WHERE user_id=$1 AND id = ANY($2::uuid[]) AND category_status='needs_review'`, [uid, ids, category]);
      n += r.rowCount ?? 0;
    }
    return reply.send({ suggested: n, pending: pend.length });
  });

  // Saldo agregado sobre TODAS as transações realizadas (não limitado às 200 da
  // lista). O dashboard usava as 200 carregadas e o saldo saía errado com muitos
  // lançamentos. Aqui o SUM roda no banco, sobre o histórico inteiro.
  app.get("/api/transactions/summary", async (req, reply) => {
    const row = await one<{ saldo_conta: number; fatura_aberta: number; n: number; has_card: boolean }>(
      `WITH t AS (
         SELECT type, amount, card_id,
           (invoice_id IS NULL OR EXISTS (
              SELECT 1 FROM public.card_invoices ci
              WHERE ci.id = transactions.invoice_id AND ci.status = 'paid')) AS cash_counted
         FROM public.transactions
         WHERE user_id = $1 AND status <> 'planned'
       )
       SELECT
         COALESCE((SELECT opening_balance FROM public.profiles WHERE id = $1), 0)::float
           + COALESCE((SELECT SUM(opening_balance) FROM public.accounts WHERE user_id = $1), 0)::float
           + COALESCE(SUM(CASE WHEN type = 'income' THEN amount
                              WHEN cash_counted THEN -amount ELSE 0 END), 0)::float AS saldo_conta,
         COALESCE(SUM(CASE WHEN type = 'expense' AND card_id IS NOT NULL AND NOT cash_counted
                           THEN amount ELSE 0 END), 0)::float AS fatura_aberta,
         COUNT(*)::int AS n,
         bool_or(card_id IS NOT NULL) AS has_card
       FROM t`,
      [req.authUser!.id],
    );
    return reply.send({
      saldo_conta: row?.saldo_conta ?? 0,
      fatura_aberta: row?.fatura_aberta ?? 0,
      count: row?.n ?? 0,
      has_card: row?.has_card ?? false,
    });
  });

  // ---------- DASHBOARD (Fase 3): métricas SEPARADAS, calculadas no servidor ----------
  // Separa explicitamente saldo, consumo (expense), receita (income), transferências e
  // pendências (needs_review). Todos os totais do PERÍODO usam o MESMO filtro. O saldo é
  // o saldo bancário REAL acumulado (todo o histórico, inclui transferências). Uma única
  // consulta por bloco (sem N+1, sem soma no cliente). "Classe efetiva": movement_class
  // explícito, com fallback para o `type` contábil em lançamentos ainda não classificados.
  const dashSchema = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    account_id: z.string().uuid().optional(), // relatórios: filtra as métricas do período por conta
  });
  app.get("/api/dashboard", async (req, reply) => {
    const parsed = dashSchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "Filtros inválidos" });
    const uid = req.authUser!.id;
    const { from, to, account_id } = parsed.data;

    // filtro de período (+ conta opcional) — aplicado IGUAL em TODAS as métricas do período.
    const periodCond = "transaction_date >= COALESCE($2::date,'-infinity') AND transaction_date <= COALESCE($3::date,'infinity') AND status <> 'planned' AND ($4::uuid IS NULL OR account_id = $4)";
    const P = [uid, from ?? null, to ?? null, account_id ?? null];

    // classe efetiva: needs_review/transfer são explícitos; NULL cai no type contábil.
    const MCLASS = `CASE
        WHEN category_status='needs_review' THEN 'needs_review'
        WHEN movement_class IN ('transfer','needs_review') THEN movement_class
        WHEN movement_class IN ('expense','income') THEN movement_class
        ELSE (CASE WHEN type='income' THEN 'income' ELSE 'expense' END) END`;

    // 1) SALDO bancário REAL — acumulado, todo o histórico, inclui transferências (a
    //    transferência move o saldo da conta como qualquer débito/crédito). Base =
    //    opening do perfil (carteira/lançamentos sem conta) + Σ aberturas das contas
    //    (extrato importado seta a abertura da conta). Sem filtro de arquivada: o SUM
    //    de transações já conta as arquivadas, então a abertura também conta — assim
    //    arquivar NÃO altera o saldo global (abertura e movimento da conta permanecem
    //    ambos contados). Nota: por isso este saldo (patrimônio histórico) difere do
    //    total de /contas, que consolida só as contas ATIVAS — escopos diferentes.
    const saldo = await one<{ saldo: number }>(
      `SELECT COALESCE((SELECT opening_balance FROM public.profiles WHERE id=$1),0)::float
              + COALESCE((SELECT SUM(opening_balance) FROM public.accounts WHERE user_id=$1),0)::float
              + COALESCE(SUM(CASE WHEN type='income' THEN amount
                                  WHEN (invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.card_invoices ci WHERE ci.id=transactions.invoice_id AND ci.status='paid'))
                                  THEN -amount ELSE 0 END),0)::float AS saldo
         FROM public.transactions WHERE user_id=$1 AND status <> 'planned'`, [uid]);

    // 2-5) blocos do PERÍODO, por classe efetiva — uma passada agregada.
    const byClass = (await query<{ mclass: string; total: number; n: number }>(
      `SELECT ${MCLASS} AS mclass, COALESCE(SUM(amount),0)::float total, COUNT(*)::int n
         FROM public.transactions WHERE user_id=$1 AND ${periodCond}
        GROUP BY 1`, P)).rows;
    const cls = (k: string) => byClass.find((r) => r.mclass === k) ?? { total: 0, n: 0 };

    // consumo por categoria (só expense) — server-side, conjunto completo do período.
    const byCategory = (await query<{ category: string; total: number; n: number }>(
      `SELECT category, SUM(amount)::float total, COUNT(*)::int n
         FROM public.transactions
        WHERE user_id=$1 AND ${periodCond} AND ${MCLASS}='expense'
        GROUP BY category ORDER BY SUM(amount) DESC`, P)).rows;

    // principais favorecidos do consumo (só expense) — normalizado (mesmo agrupamento da revisão).
    const byPayee = (await query<{ payee: string; total: number; n: number }>(
      `SELECT trim(lower(regexp_replace(regexp_replace(coalesce(description,''),
                '^(PIX ENVIADO|PIX RECEBIDO|DEB PIX QR COD DIN|DEB PIX|CRED PIX|DEVOLUCAO PIX RECEBIDO|PAG BOLETO|PAGAMENTO DE BOLETO)\\s*','','i'),
                '\\s*\\*.*$','','g'))) AS payee,
              SUM(amount)::float total, COUNT(*)::int n
         FROM public.transactions
        WHERE user_id=$1 AND ${periodCond} AND ${MCLASS}='expense' AND coalesce(description,'') <> ''
        GROUP BY 1 ORDER BY SUM(amount) DESC LIMIT 8`, P)).rows;

    // evolução do consumo por mês (só expense) — server-side.
    const series = (await query<{ month: string; total: number }>(
      `SELECT to_char(date_trunc('month', transaction_date),'YYYY-MM') AS month, SUM(amount)::float total
         FROM public.transactions
        WHERE user_id=$1 AND ${periodCond} AND ${MCLASS}='expense'
        GROUP BY 1 ORDER BY 1`, P)).rows;

    // ── NÍVEL 1: FLUXO DE CAIXA REAL ────────────────────────────────────────
    // "Liquidado": o débito realmente saiu da conta (compra de cartão só conta
    // quando a fatura é paga) — MESMA regra do saldo, garantindo a identidade
    // saldo_inicial + entradas_brutas - saídas_brutas = saldo_final.
    const SETTLED = `(invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.card_invoices ci WHERE ci.id=transactions.invoice_id AND ci.status='paid'))`;
    const SIGN = `CASE WHEN type='income' THEN amount WHEN ${SETTLED} THEN -amount ELSE 0 END`;

    // Saldo inicial = saldo bancário real IMEDIATAMENTE ANTES do período (respeita conta).
    // Sem 'from' → não há histórico anterior: saldo inicial é o opening_balance.
    const saldoIni = await one<{ s: number }>(
      `SELECT (CASE WHEN $3::uuid IS NULL
                THEN COALESCE((SELECT opening_balance FROM public.profiles WHERE id=$1),0)
                     + COALESCE((SELECT SUM(opening_balance) FROM public.accounts WHERE user_id=$1),0)
                ELSE COALESCE((SELECT opening_balance FROM public.accounts WHERE id=$3 AND user_id=$1),0) END)::float
              + COALESCE(SUM(${SIGN}),0)::float AS s
         FROM public.transactions
        WHERE user_id=$1 AND status <> 'planned'
          AND ($2::date IS NOT NULL AND transaction_date < $2::date)
          AND ($3::uuid IS NULL OR account_id = $3)`, [uid, from ?? null, account_id ?? null]);
    const saldo_inicial = saldoIni?.s ?? 0;

    // Totais BRUTOS do período + composição por direção (transferências e pendências).
    const gross = await one<{
      entradas_brutas: number; entradas_n: number; saidas_brutas: number; saidas_n: number;
      transf_receb: number; transf_receb_n: number; transf_env: number; transf_env_n: number;
      pend_cred: number; pend_cred_n: number; pend_deb: number; pend_deb_n: number;
    }>(
      `SELECT
         COALESCE(SUM(amount) FILTER (WHERE type='income'),0)::float entradas_brutas,
         COUNT(*) FILTER (WHERE type='income')::int entradas_n,
         COALESCE(SUM(amount) FILTER (WHERE type='expense' AND ${SETTLED}),0)::float saidas_brutas,
         COUNT(*) FILTER (WHERE type='expense' AND ${SETTLED})::int saidas_n,
         COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='transfer' AND type='income'),0)::float transf_receb,
         COUNT(*) FILTER (WHERE ${MCLASS}='transfer' AND type='income')::int transf_receb_n,
         COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='transfer' AND type='expense'),0)::float transf_env,
         COUNT(*) FILTER (WHERE ${MCLASS}='transfer' AND type='expense')::int transf_env_n,
         COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='needs_review' AND type='income'),0)::float pend_cred,
         COUNT(*) FILTER (WHERE ${MCLASS}='needs_review' AND type='income')::int pend_cred_n,
         COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='needs_review' AND type='expense'),0)::float pend_deb,
         COUNT(*) FILTER (WHERE ${MCLASS}='needs_review' AND type='expense')::int pend_deb_n
       FROM public.transactions WHERE user_id=$1 AND ${periodCond}`, P);
    const g = gross!;
    const variacao = g.entradas_brutas - g.saidas_brutas;
    const saldo_final = saldo_inicial + variacao;

    // FLUXO por mês: barras = Entradas brutas (verde) × Saídas brutas (vermelho).
    // Cada barra traz a COMPOSIÇÃO (receita/transferência/pendência) para o tooltip —
    // nada sem nome, valor e regra. A soma dos componentes = a barra bruta.
    const fluxo = (await query<{
      month: string; entradas_brutas: number; saidas_brutas: number;
      receita: number; transf_receb: number; pend_cred: number;
      consumo: number; transf_env: number; pend_deb: number;
    }>(
      `SELECT to_char(date_trunc('month', transaction_date),'YYYY-MM') AS month,
              COALESCE(SUM(amount) FILTER (WHERE type='income'),0)::float entradas_brutas,
              COALESCE(SUM(amount) FILTER (WHERE type='expense' AND ${SETTLED}),0)::float saidas_brutas,
              COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='income'),0)::float receita,
              COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='transfer' AND type='income'),0)::float transf_receb,
              COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='needs_review' AND type='income'),0)::float pend_cred,
              COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='expense' AND ${SETTLED}),0)::float consumo,
              COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='transfer' AND type='expense' AND ${SETTLED}),0)::float transf_env,
              COALESCE(SUM(amount) FILTER (WHERE ${MCLASS}='needs_review' AND type='expense' AND ${SETTLED}),0)::float pend_deb
         FROM public.transactions
        WHERE user_id=$1 AND ${periodCond}
        GROUP BY 1 ORDER BY 1`, P)).rows;

    // cobertura de classificação HONESTA (do período): quanto está confirmado/auto vs pendente.
    const coverage = await one<{ total: number; classified: number; pending: number; pending_amount: number }>(
      `SELECT COUNT(*)::int total,
              COUNT(*) FILTER (WHERE category_status IN ('auto','confirmed'))::int classified,
              COUNT(*) FILTER (WHERE category_status='needs_review')::int pending,
              COALESCE(SUM(amount) FILTER (WHERE category_status='needs_review'),0)::float pending_amount
         FROM public.transactions WHERE user_id=$1 AND ${periodCond}`, P);

    const totalPeriod = byClass.reduce((s, r) => s + r.n, 0);
    return reply.send({
      period: { from: from ?? null, to: to ?? null, account_id: account_id ?? null },
      saldo_conta: saldo?.saldo ?? 0,                       // real, todo histórico (topo do app)
      // NÍVEL 1 — Fluxo de Caixa Real (fecha por identidade contábil)
      fluxo_caixa: {
        saldo_inicial, entradas_brutas: g.entradas_brutas, entradas_count: g.entradas_n,
        saidas_brutas: g.saidas_brutas, saidas_count: g.saidas_n, variacao, saldo_final,
      },
      // NÍVEL 2 — Visão Financeira Gerencial (receita/consumo reais + composição)
      consumo: { total: cls("expense").total, count: cls("expense").n, by_category: byCategory, by_payee: byPayee, series },
      receita: { total: cls("income").total, count: cls("income").n },
      fluxo,
      transferencias: {
        total: cls("transfer").total, count: cls("transfer").n,
        recebidas: { total: g.transf_receb, count: g.transf_receb_n },
        enviadas: { total: g.transf_env, count: g.transf_env_n },
      },
      pendencias: {
        count: cls("needs_review").n, total: cls("needs_review").total,
        credito: { total: g.pend_cred, count: g.pend_cred_n },
        debito: { total: g.pend_deb, count: g.pend_deb_n },
        pct: totalPeriod ? Math.round((cls("needs_review").n / totalPeriod) * 1000) / 10 : 0,
      },
      cobertura: {
        total: coverage?.total ?? 0,
        classificado: coverage?.classified ?? 0,
        pendente: coverage?.pending ?? 0,
        pendente_valor: coverage?.pending_amount ?? 0,
        classificado_pct: coverage?.total ? Math.round((coverage.classified / coverage.total) * 1000) / 10 : 0,
      },
    });
  });

  // Cria transação (origem 'app').
  app.post("/api/transactions", async (req, reply) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const t = parsed.data;

    // Compra no cartão (opcional): resolve a fatura do ciclo da data da compra.
    let cardId = t.card_id ?? null;
    let invoiceId: string | null = null;
    if (cardId) {
      const inv = await ensureInvoice(pool, req.authUser!.id, cardId, t.transaction_date ?? localTodayISO());
      if (inv) {
        invoiceId = inv.id;
        if (inv.created) await syncInvoiceReminders(inv.id, req.authUser!.id, inv.card_name, inv.due_date, "open").catch(() => {});
      } else {
        cardId = null;
      }
    }

    const row = await one(
      `INSERT INTO public.transactions
         (user_id, type, category, description, amount, transaction_date, status, due_date, source, card_id, invoice_id,
          occurred_at, occurred_time_precision, imported_at, movement_class, category_status, category_source, category_confidence, account_id)
       VALUES ($1,$2::public.transaction_type,$3,$4,$5, COALESCE($6, $9::date), COALESCE($7,'realized'), $8, 'app', $10, $11,
          COALESCE($6, $9::date)::timestamptz, 'date', now(), $2::text, 'confirmed', 'manual', 1.0,
          (SELECT id FROM public.accounts WHERE id=$12 AND user_id=$1 AND archived_at IS NULL))
       RETURNING id, type, category, description, amount, transaction_date, status, due_date, source, created_at, card_id,
              occurred_at, occurred_time_precision,
              (invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.card_invoices ci WHERE ci.id = transactions.invoice_id AND ci.status = 'paid')) AS cash_counted`,
      [
        req.authUser!.id,
        t.type,
        t.category,
        t.description ?? null,
        t.amount,
        t.transaction_date ?? null,
        t.status ?? null,
        t.due_date ?? null,
        localTodayISO(),
        cardId,
        invoiceId,
        t.account_id ?? null,
      ],
    );
    // Aviso de estouro de limite (só compra no cartão). Sem * do WhatsApp no web.
    const alert = cardId && t.type === "expense" ? await cardLimitAlert(req.authUser!.id, cardId, t.amount) : null;
    return reply.code(201).send({ transaction: row, card_alert: alert ? alert.replace(/\*/g, "") : null });
  });

  // Atualiza transação do usuário.
  // DETALHE com PROVENIÊNCIA (Fase 2): origem, documento vinculado, descrição original
  // e normalizada, datas (transação vs recebimento), regra/parser, classe/categoria/
  // confiança + MOTIVO de revisão, e histórico de alterações. Sempre escopado ao user_id.
  app.get("/api/transactions/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const t = await one<Record<string, unknown>>(
      `SELECT t.id, t.type, t.category, t.description, t.amount::float AS amount,
              to_char(t.transaction_date,'YYYY-MM-DD') AS transaction_date,
              t.occurred_at, t.occurred_time_precision, t.source_datetime_raw,
              t.imported_at, t.source, t.direction_evidence, t.source_direction_raw,
              t.normalized_description, t.category_confidence::float AS category_confidence,
              t.category_source, t.category_status, t.movement_class, t.reconciliation_status,
              t.document_id,
              d.filename AS document_filename, d.mime AS document_mime, d.size AS document_size,
              d.source AS document_source, d.created_at AS document_received_at
         FROM public.transactions t
         LEFT JOIN public.documents d ON d.id = t.document_id AND d.user_id = t.user_id
        WHERE t.id = $1 AND t.user_id = $2`,
      [id.data, req.authUser!.id]);
    if (!t) return reply.code(404).send({ error: "Transação não encontrada" });

    const { originLabel, reviewReasonLabel } = await import("../lib/provenance");
    const audit = (await query(
      `SELECT field, old_value, new_value, changed_by, created_at
         FROM public.transaction_audit WHERE transaction_id = $1 ORDER BY created_at DESC LIMIT 50`, [id.data])).rows;

    return reply.send({
      transaction: t,
      provenance: {
        origin: originLabel(String(t.source ?? ""), t.document_mime as string | null),
        review_reason: t.category_status === "needs_review" ? reviewReasonLabel(String(t.description ?? "")) : null,
        has_document: t.document_id != null,
      },
      audit,
    });
  });

  // PREVIEW SEGURO do documento vinculado a uma transação (Fase 2, trava 1). Autorização
  // por user_id (nunca URL pública / acesso cruzado). Inline p/ imagem/PDF (preview no
  // app), attachment p/ o resto. nosniff sempre. Reusa o documento já vinculado à transação.
  app.get("/api/transactions/:id/document", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const doc = await one<{ filename: string; mime: string; size: number; storage_path: string }>(
      `SELECT d.filename, d.mime, d.size, d.storage_path
         FROM public.transactions t JOIN public.documents d ON d.id = t.document_id
        WHERE t.id = $1 AND t.user_id = $2 AND d.user_id = $2`,
      [id.data, req.authUser!.id]);
    if (!doc) return reply.code(404).send({ error: "Documento não encontrado" });
    const { resolveDocumentPath } = await import("../lib/storage");
    const { createReadStream } = await import("node:fs");
    const abs = resolveDocumentPath(doc.storage_path, req.authUser!.id);
    if (!abs) return reply.code(410).send({ error: "Arquivo indisponível" });
    const previewable = doc.mime.startsWith("image/") || doc.mime === "application/pdf";
    reply
      .header("Content-Type", doc.mime)
      .header("Content-Length", doc.size)
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, no-store")
      .header("Content-Disposition", `${previewable ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
    return reply.send(createReadStream(abs));
  });

  app.patch("/api/transactions/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });

    const fields = parsed.data as Record<string, unknown>;
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });

    // Estado ANTERIOR dos campos auditáveis (p/ o histórico de mudança manual, Fase 2).
    const auditable = ["category", "movement_class"];
    const prev = auditable.some((k) => keys.includes(k))
      ? await one<Record<string, string | null>>(
          `SELECT category, movement_class FROM public.transactions WHERE id = $1 AND user_id = $2`, [id.data, req.authUser!.id])
      : null;

    const sets: string[] = [];
    const params: unknown[] = [];
    for (const k of keys) {
      params.push(fields[k]);
      sets.push(`${k} = $${params.length}`);
    }
    // Edição manual de categoria/classe passa a valer como confirmação humana.
    if (keys.includes("category") || keys.includes("movement_class")) {
      sets.push("category_status = 'confirmed'", "category_source = 'manual'");
    }
    params.push(id.data, req.authUser!.id);
    const row = await one(
      `UPDATE public.transactions SET ${sets.join(", ")}
       WHERE id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING id, type, category, description, amount, transaction_date, status, due_date, source, created_at, card_id, movement_class, category_status,
              (invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.card_invoices ci WHERE ci.id = transactions.invoice_id AND ci.status = 'paid')) AS cash_counted`,
      params,
    );
    if (!row) return reply.code(404).send({ error: "Transação não encontrada" });

    // Trilha imutável de alterações (histórico + base p/ regra aprendida na Fase 3).
    if (prev) {
      for (const f of auditable) {
        if (keys.includes(f) && String(prev[f] ?? "") !== String(fields[f] ?? "")) {
          await query(
            `INSERT INTO public.transaction_audit (transaction_id, user_id, field, old_value, new_value, changed_by)
             VALUES ($1, $2, $3, $4, $5, 'user')`,
            [id.data, req.authUser!.id, f, prev[f], String(fields[f])]);
        }
      }
    }
    return reply.send({ transaction: row });
  });

  // Remove transação do usuário.
  app.delete("/api/transactions/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const { rowCount } = await query(
      "DELETE FROM public.transactions WHERE id = $1 AND user_id = $2",
      [id.data, req.authUser!.id],
    );
    if (rowCount === 0) return reply.code(404).send({ error: "Transação não encontrada" });
    return reply.code(204).send();
  });
}
