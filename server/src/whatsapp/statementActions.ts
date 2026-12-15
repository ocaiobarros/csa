// Ações sobre um extrato/nota lido de mídia (imagem/PDF): REGISTRAR em lote ou
// EXCLUIR em massa os lançamentos correspondentes. Como o anexo chega pelo caminho
// de mídia e a resposta ("registrar"/"excluir"/"sim") chega como texto pelo router,
// o estado é guardado em public.conversation_state (cruza os dois caminhos).
//
// Fluxo (2+ lançamentos): mídia → pergunta REGISTRAR ou EXCLUIR (estado
// stmt_choose_action). Se EXCLUIR → casa com transações existentes e pede
// confirmação (estado stmt_confirm_delete). Só o "SIM" executa o DELETE.
// Nota avulsa (1 lançamento) NÃO passa por aqui: é registrada direto.

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { query, one } from "../db";
import { logSystem } from "../lib/syslog";
import { metrics } from "../lib/metrics";
import { normalize } from "./normalize";
import { CATEGORY_NAMES } from "./parser";
import { localTodayISO } from "../lib/time";
import { config } from "../config";
import type { StatementItem } from "../ai/client";
import { reconcile, correctDirectionsFromBalance, type ReconItem, type Granularity, type DirCorrectable } from "../ai/reconciliation";
import { canonicalizeStatement, applyCanonical } from "../ai/canonicalize";
import { classify } from "../ai/categorize";
import { ledgerWriteGate } from "../ai/ledgerGate";
import { REGISTRY, type LayoutId } from "../ai/adapters";

// Offset de fuso da aplicação (fallback quando o documento/usuário não define um).
// Ex.: -4 → "-04:00". Configurável via TZ_OFFSET_HOURS — não é hardcode.
const TZ_OFFSET = (() => {
  const h = config.tzOffsetHours;
  const sign = h < 0 ? "-" : "+";
  const abs = Math.abs(h);
  return `${sign}${String(Math.floor(abs)).padStart(2, "0")}:${String(Math.round((abs % 1) * 60)).padStart(2, "0")}`;
})();

const fmtBRL = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const ddmm = (iso: string | null) => (iso ? iso.split("-").reverse().slice(0, 2).join("/") : "");
const cents = (n: number) => Math.round(n * 100);

// ---------- Associação a CONTA (import de extrato ↔ conta do usuário) ----------
// Instituição por layout de EXTRATO. O import vincula os lançamentos a uma conta
// do banco (acha por instituição ou cria) e aplica a ABERTURA do extrato como
// saldo inicial da conta — só assim o saldo "bate" com o banco. Nota/comprovante
// avulso (layout fora deste mapa) segue SEM conta, como antes.
const INSTITUTION_BY_LAYOUT: Partial<Record<LayoutId, string>> = {
  caixa_account_period_v1: "Caixa",
  caixa_extrato_periodo_mobile: "Caixa",
  picpay_account_v1: "PicPay",
  itau_account_statement_v1: "Itaú",
  bradesco_mobile_account_v1: "Bradesco",
  banco_do_brasil_extrato_v1: "Banco do Brasil",
  nubank_account_v1: "Nubank",
  inter_account_v1: "Banco Inter",
};

type Exec = (t: string, p: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }>;

/** Acha (por instituição) ou cria a CONTA do usuário para o banco do extrato.
 *  `wasFresh` = conta zerada (abertura 0 E sem lançamentos): só então a abertura
 *  do extrato é aplicada, evitando clobber em reimport mensal (a conta já teria
 *  lançamentos → wasFresh=false). null → layout não é de extrato bancário. */
async function resolveStatementAccount(
  exec: Exec, source: string, userId: string, layoutId: LayoutId | null,
): Promise<{ accountId: string; wasFresh: boolean } | null> {
  const institution = layoutId ? INSTITUTION_BY_LAYOUT[layoutId] : undefined;
  if (!institution) return null;
  // Serializa find-or-create concorrente do MESMO (usuário, instituição): dois
  // extratos do mesmo banco importados em paralelo não criam contas duplicadas nem
  // disputam a abertura. Lock transacional (o worker roda em transação) — libera no
  // commit. Em modo pool (sem transação) é inócuo, sem efeito colateral.
  await exec(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [userId, institution]);
  const cands = (await exec(
    `SELECT a.id, a.opening_balance::text AS opening_balance,
            (SELECT count(*) FROM public.transactions t WHERE t.account_id = a.id AND t.status <> 'planned')::text AS n
       FROM public.accounts a
      WHERE a.user_id = $1 AND a.archived_at IS NULL AND lower(a.institution) = lower($2)
      ORDER BY a.created_at ASC`, [userId, institution])).rows as
    Array<{ id: string; opening_balance: string; n: string }>;
  // Ambíguo: 2+ contas ativas da MESMA instituição (o extrato não traz agência/conta
  // para desambiguar) → NÃO auto-associa; segue SEM conta (como antes), evitando
  // atribuir ao banco errado. Loga para observabilidade (distingue de "avulso").
  // Caso raro hoje; desambiguação fina (agência/conta) fica para depois.
  if (cands.length > 1) {
    await logSystem(source, "warn", "account_ambiguous_multiple_same_institution: import SEM conta",
      { institution, candidates: cands.length }, userId);
    return null;
  }
  const found = cands[0];
  if (found) return { accountId: found.id, wasFresh: Number(found.opening_balance) === 0 && Number(found.n) === 0 };
  const created = (await exec(
    `INSERT INTO public.accounts (user_id, name, institution, type, opening_balance, color)
     VALUES ($1, $2, $2, 'checking', 0, '#64748b') RETURNING id`, [userId, institution])).rows[0] as { id: string };
  return { accountId: created.id, wasFresh: true };
}

// ---------- Estado de conversa (uma pendência por usuário) ----------

interface PendingState { state: string; context: Record<string, unknown> }

export async function setPendingState(userId: string, phone: string, state: string, context: Record<string, unknown>): Promise<void> {
  await query("DELETE FROM public.conversation_state WHERE user_id = $1", [userId]);
  await query(
    `INSERT INTO public.conversation_state (user_id, phone_number, state, context, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, now() + interval '30 minutes')`,
    [userId, phone, state, JSON.stringify(context)],
  );
}

export async function getPendingState(userId: string): Promise<PendingState | null> {
  return one<PendingState>(
    `SELECT state, context FROM public.conversation_state
     WHERE user_id = $1 AND expires_at > now()
     ORDER BY updated_at DESC LIMIT 1`,
    [userId],
  );
}

export async function clearPendingState(userId: string): Promise<void> {
  await query("DELETE FROM public.conversation_state WHERE user_id = $1", [userId]);
}

// ---------- Registro em lote ----------

export type CommitStatus = "COMPLETED" | "REVIEW_REQUIRED";
export interface CommitResult {
  status: CommitStatus; reply: string; written: number;
  /** §28: motivo estruturado do REVIEW_REQUIRED, para gravar no job (error_code/detail). */
  reviewCode?: string; reviewDetail?: string;
}

export interface CommitOptions {
  /** Layout detectado — o GATE de certificação depende dele. null = desconhecido. */
  layoutId: LayoutId | null;
  openingBalance?: number | null;
  /** Saldo FINAL declarado pelo extrato. A abertura aplicada na conta é derivada
   *  daqui (final − Σ dos lançamentos) para o saldo do app BATER com o banco em
   *  QUALQUER layout, mesmo os sem opening explícito (PicPay/Itaú). */
  finalBalance?: number | null;
  /** Granularidade de saldo declarada pelo adapter (default TRANSACTION). */
  granularity?: Granularity;
  checkpoints?: { key: string; balance: number }[];
  /** Client de transação (worker) — o INSERT no ledger participa da MESMA tx do
   *  outbox, garantindo atomicidade commit+evento. Sem client → usa o pool. */
  client?: PoolClient;
}

/** Grava os lançamentos no ledger — PASSANDO PELO GATE DE CERTIFICAÇÃO.
 *  Layout não-certificado / desconhecido / extração vazia → ZERO gravações e
 *  estado REVIEW_REQUIRED (nada de "arquivado" mudo). Idempotência por arquivo+índice.
 *  Reaproveitado pelo caminho de mídia (nota avulsa) e pela escolha "registrar". */
export async function registerStatementItems(
  source: string, userId: string, fingerprint: string, filename: string, mime: string, items: StatementItem[],
  opts: CommitOptions,
): Promise<CommitResult> {
  const today = localTodayISO();
  const kind = mime === "application/pdf" ? "pdf" : "image";

  // ---------- GATE (ponto único de escrita financeira) ----------
  const gate = ledgerWriteGate(opts.layoutId, items.length);
  if (!gate.allow) {
    await logSystem(source, "warn", "Gate: escrita no ledger BLOQUEADA (0 lançamentos)",
      { layoutId: opts.layoutId, reason: gate.reason, count: items.length, kind }, userId);
    return { status: "REVIEW_REQUIRED", reply: reviewRequiredMessage(gate.reason, filename), written: 0 };
  }

  // ---------- CANONICALIZAÇÃO + reconciliação, na GRANULARIDADE do adapter ----------
  // TRANSACTION (extrato-imagem CAIXA, saldo por linha): a Vision é OBSERVAÇÃO, não
  // fato. O canonicalizer determinístico (§Incidente#3) fixa ordem (visual→financeira,
  // ASC/DESC explícito), deriva direção pela cadeia, RECONSTRÓI saldo isolado só quando
  // há solução ÚNICA corroborada por vizinhos, e reconcilia em centavos exatos. Nunca
  // inventa saldo, nunca mexe em amount, nunca corrige por descrição. Ambíguo ⇒ CONFLICT.
  // Outras granularidades (DAY/STATEMENT — Itaú/PicPay) seguem o caminho clássico.
  const granularity = opts.granularity ?? "TRANSACTION";
  const perItemStatus: string[] = new Array(items.length).fill("NOT_AVAILABLE");
  let sourceDirRaw: (string | null)[] = items.map((it) => it.type);
  let reconPass = 0, reconConflict = 0;

  if (granularity === "TRANSACTION") {
    const canon = canonicalizeStatement(items, opts.openingBalance ?? null);
    const { rawDirectionRaw } = applyCanonical(items, canon); // muta items p/ canônico; preserva raw
    sourceDirRaw = rawDirectionRaw;
    for (const nd of canon.nodes) {
      perItemStatus[nd.visualSeq] = nd.balanceState === "RECONSTRUCTED" ? "CHAIN_RECONSTRUCTED"
        : nd.balanceState === "CORROBORATED" ? "PASS"
        : nd.balanceState === "CONFLICT" ? "CONFLICT" : "NOT_AVAILABLE";
    }
    reconPass = canon.reconciliation.pass; reconConflict = canon.reconciliation.conflict;
    metrics.counter("canonicalize_direction_corrections", canon.resolution.canonicalDirectionCorrections, { layout: opts.layoutId ?? "unknown" });
    metrics.counter("canonicalize_balance_reconstructed", canon.resolution.reconstructedBalances, { layout: opts.layoutId ?? "unknown" });
    await logSystem(source, "info", "canonicalize: extrato-imagem resolvido",
      { orientation: canon.orientation, ...canon.resolution, overall: canon.reconciliation.overall, layoutId: opts.layoutId }, userId);
  } else {
    // Caminho clássico (DAY/STATEMENT/BLOCK/NONE): correção por saldo em ordem de origem + reconcile.
    const dirItems: DirCorrectable[] = items.map((it) => ({
      type: it.type, amount: it.amount, balanceAfter: it.balance_after, sourceDirectionRaw: it.type, directionEvidence: it.direction_evidence,
    }));
    const dc = correctDirectionsFromBalance(dirItems, opts.openingBalance ?? null);
    for (let i = 0; i < items.length; i++) { items[i].type = dirItems[i].type; items[i].direction_evidence = dirItems[i].directionEvidence ?? items[i].direction_evidence; }
    sourceDirRaw = dirItems.map((d, i) => d.sourceDirectionRaw ?? items[i].type);
    const recon = reconcile(
      items.map<ReconItem>((it) => ({ amount: it.amount, type: it.type, balanceAfter: it.balance_after, sortKey: `${it.date ?? today}T${it.time ?? "00:00:00"}`, balanceAffecting: it.balance_affecting })),
      granularity, { openingBalance: opts.openingBalance ?? null, checkpoints: opts.checkpoints },
    );
    for (let i = 0; i < items.length; i++) perItemStatus[i] = recon.perItem[i] ?? "NOT_AVAILABLE";
    reconPass = recon.pass; reconConflict = recon.conflict;
  }

  // ---------- 2ª BARREIRA: reconciliação BLOQUEIA commit inconsistente ----------
  // CONFLICT = dados suficientes E a matemática NÃO fecha (após canonicalização). NÃO
  // grava silenciosamente — REVIEW_REQUIRED, ZERO ledger write, com error_code/detail
  // (§28). Fail-closed permanece: ambíguo/irrecuperável nunca vira corrupção financeira.
  if (reconConflict > 0) {
    metrics.counter("reconciliation_blocked_commit", 1, { granularity });
    const detail = `granularity=${granularity} conflict=${reconConflict} pass=${reconPass} layout=${opts.layoutId ?? "unknown"}`;
    await logSystem(source, "error", "reconciliation_blocked_commit: CONFLICT — 0 ledger write", { detail }, userId);
    return { status: "REVIEW_REQUIRED", reply: reviewRequiredMessage("RECONCILIATION_CONFLICT", filename), written: 0,
      reviewCode: "RECONCILIATION_CONFLICT", reviewDetail: detail };
  }

  // ---------- 3ª BARREIRA: SALDO FINAL declarado × final da CADEIA ----------
  // A cadeia pode fechar internamente (checkpoints/saldo por linha) e AINDA assim o
  // "Saldo total"/"Saldo final do período" declarado divergir (item perdido, extrato
  // inconsistente). Como a abertura da conta é DERIVADA do saldo final, uma divergência
  // viraria saldo "certo" com dado errado. Cross-check independente → REVIEW se divergir.
  if (opts.finalBalance != null && Number.isFinite(opts.finalBalance)) {
    // Final da CADEIA, independente da abertura informada (o canonicalizer TRANSACTION
    // pode ter DERIVADO outra abertura quando a observada é suspeita — usar opening+Σ
    // aqui causaria falso bloqueio). Ordem: último checkpoint (DAY/estrutural) → saldo
    // do lançamento cronologicamente mais recente (TRANSACTION) → opening+Σ (só quando
    // não há nenhuma âncora de saldo).
    let chainFinalCents: number | null = null;
    if (opts.checkpoints && opts.checkpoints.length) {
      const last = [...opts.checkpoints].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).pop()!;
      chainFinalCents = Math.round(last.balance * 100);
    } else {
      let bestDate: string | null = null;
      for (const it of items) if (it.balance_after != null && (bestDate === null || (it.date ?? "") >= bestDate)) {
        bestDate = it.date ?? ""; chainFinalCents = Math.round(it.balance_after * 100);
      }
    }
    if (chainFinalCents == null && opts.openingBalance != null && Number.isFinite(opts.openingBalance)) {
      const netAffCents = items.reduce((s, it) => s + (it.balance_affecting === false ? 0 : (it.type === "income" ? 1 : -1) * Math.round(it.amount * 100)), 0);
      chainFinalCents = Math.round(opts.openingBalance * 100) + netAffCents;
    }
    if (chainFinalCents != null && chainFinalCents !== Math.round(opts.finalBalance * 100)) {
      metrics.counter("final_balance_mismatch", 1, { granularity });
      const detail = `declared_final=${opts.finalBalance} chain_final=${chainFinalCents / 100} granularity=${granularity} layout=${opts.layoutId ?? "unknown"}`;
      await logSystem(source, "error", "final_balance_mismatch: saldo final declarado ≠ cadeia — 0 ledger write", { detail }, userId);
      return { status: "REVIEW_REQUIRED", reply: reviewRequiredMessage("FINAL_BALANCE_MISMATCH", filename), written: 0,
        reviewCode: "FINAL_BALANCE_MISMATCH", reviewDetail: detail };
    }
  }
  // Monta arrays paralelos e grava TUDO numa query (UNNEST), DIRETO em
  // transactions. Antes enfileirava 1 job por lançamento e um worker drenava
  // 25 a cada ~70s — um extrato de 110 linhas levava minutos. Agora é 1 INSERT.
  // Nome do titular p/ detectar transferência entre contas próprias (§5).
  const ownerName = (await one<{ full_name: string | null }>("SELECT full_name FROM public.profiles WHERE id = $1", [userId]))?.full_name ?? null;
  // Documento de origem (rastreabilidade §2): resolve pelo content_sha256 (= fingerprint).
  const docId = (await one<{ id: string }>("SELECT id FROM public.documents WHERE user_id = $1 AND content_sha256 = $2 ORDER BY created_at DESC LIMIT 1", [userId, fingerprint]))?.id ?? null;
  // Regras do usuário: aprendidas na revisão (category_rules) + palavras-chave das
  // CATEGORIAS do usuário (gestão de categorias) — ambas alimentam o classify. As
  // regras aprendidas vêm primeiro (maior precedência que as keywords de categoria).
  const learnedRules = (await query<{ pattern: string; category: string; movement_class: string }>(
    "SELECT pattern, category, movement_class FROM public.category_rules WHERE user_id = $1", [userId])).rows
    .map((r) => ({ pattern: r.pattern, category: r.category, movementClass: r.movement_class as "expense" | "income" | "transfer" | "needs_review" }));
  const { userCategoryRules } = await import("../lib/categories");
  const userRules = [...learnedRules, ...(await userCategoryRules(userId))];
  const types: string[] = [], cats: string[] = [], descs: string[] = [], amounts: number[] = [], dates: string[] = [], idems: string[] = [];
  const occs: string[] = [], precs: string[] = [], raws: string[] = [], dirs: (string | null)[] = [];
  const bals: (number | null)[] = [], recons: string[] = [];
  const seqs: number[] = [], rawdirs: (string | null)[] = [];
  const norms: string[] = [], confs: number[] = [], cstatuses: string[] = [], mclasses: string[] = [];
  // Idempotência: para EXTRATOS, a chave é por CONTEÚDO (tipo+valor+data+ordem entre
  // idênticos), escopada por usuário+INSTITUIÇÃO (não por layout!) — o mesmo banco pode
  // ter DOIS layouts (ex.: Caixa "página" e Caixa "mobile"); importar o mesmo lançamento
  // por modelos diferentes NÃO pode duplicar. Por isso o escopo é a instituição e a
  // chave NÃO usa saldo-por-linha (um modelo traz, o outro não). Reimportar o mesmo
  // período (arquivo/modelo diferente) grava só os novos. `occ` preserva repetidos
  // legítimos (2 lançamentos idênticos no mesmo dia). Comprovante avulso → chave por
  // ARQUIVO (cada recibo é evento único).
  const institution = opts.layoutId ? INSTITUTION_BY_LAYOUT[opts.layoutId] : undefined;
  const isStatement = !!institution;
  const seenKey = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    // CLASSIFICAÇÃO determinística no write-path — novos lançamentos já entram
    // categorizados, com movement_class (expense/income/transfer/needs_review). §1-6.
    const cls = classify(it.description ?? "", it.type, { ownerName, userRules });
    const category = cls.category;
    const txDate = it.date && it.date <= today ? it.date : today; // não-futura
    types.push(it.type); cats.push(category); descs.push(it.description || filename);
    norms.push(cls.normalized); confs.push(cls.confidence); cstatuses.push(cls.status); mclasses.push(cls.movementClass);
    amounts.push(it.amount); dates.push(txDate);
    // occurred_at = instante REAL da transação. Com hora → precisão 'second';
    // sem hora → meia-noite local com precisão 'date' (NÃO é hora inventada).
    occs.push(`${txDate}T${it.time ?? "00:00:00"}${TZ_OFFSET}`);
    precs.push(it.time ? "second" : "date");
    raws.push(it.time ? `${txDate} ${it.time}` : txDate);
    dirs.push(it.direction_evidence); // de onde veio a direção (auditoria)
    bals.push(it.balance_after); recons.push(perItemStatus[i] ?? "NOT_AVAILABLE");
    seqs.push(i);                       // ordem DENTRO do documento (fonte autoritativa)
    rawdirs.push(sourceDirRaw[i] ?? it.type); // direção crua preservada
    if (isStatement) {
      const keyDate = it.date ?? txDate;
      const base = `${it.type}:${Math.round(it.amount * 100)}:${keyDate}`;
      const occ = seenKey.get(base) ?? 0; seenKey.set(base, occ + 1); // desambigua idênticos
      idems.push(createHash("sha256").update(`stmt:${userId}:${institution}:${base}:${occ}`).digest("hex"));
    } else {
      idems.push(createHash("sha256").update(`receipt:${userId}:${fingerprint}:${i}`).digest("hex"));
    }
  }
  // ON CONFLICT casa o índice único parcial (idempotency_key WHERE NOT NULL): para
  // extratos a chave é por CONTEÚDO → reenvio do mesmo período (mesmo arquivo ou não)
  // não duplica; só entram lançamentos novos. RETURNING traz só os que entraram.
  // imported_at = now() (momento da importação); created_at = default do banco.
  // Executor: client da transação do worker (atômico c/ outbox) OU pool.
  const exec = opts.client
    ? <R extends Record<string, unknown>>(t: string, p: unknown[]) => opts.client!.query(t, p as never[]).then((r) => ({ rows: r.rows as R[], rowCount: r.rowCount ?? 0 }))
    : query;
  // Associa o import à CONTA do banco (acha/cria por instituição) — os lançamentos
  // entram já vinculados (account_id) e a abertura do extrato vira o saldo inicial
  // da conta (abaixo). Nota/comprovante avulso → acct null → segue sem conta.
  const acct = await resolveStatementAccount(exec as Exec, source, userId, opts.layoutId);
  const accountId = acct?.accountId ?? null;
  // GUARDA TEMPORAL (baseline): a abertura da conta é o baseline do período MAIS
  // ANTIGO já importado e JÁ embute todo o histórico anterior. Importar um extrato
  // de período ANTERIOR somaria movimentos que o baseline já contém → saldo em
  // dobro, silenciosamente. Sem modelo de baseline datado, BLOQUEIA (REVIEW,
  // zero escrita) quando a menor data do extrato < menor data já vinculada à conta.
  // Import cronológico (mais antigo → mais novo) e primeiro import seguem normais.
  if (acct && !acct.wasFresh && accountId) {
    const stmtMin = items.reduce<string | null>((m, it) => {
      const d = it.date && it.date <= today ? it.date : today;
      return m === null || d < m ? d : m;
    }, null);
    const existingMin = ((await exec(
      `SELECT to_char(min(transaction_date),'YYYY-MM-DD') AS d FROM public.transactions WHERE account_id = $1 AND status <> 'planned'`,
      [accountId])).rows[0] as { d: string | null } | undefined)?.d ?? null;
    if (stmtMin && existingMin && stmtMin < existingMin) {
      const bank = (opts.layoutId && INSTITUTION_BY_LAYOUT[opts.layoutId]) || "conta";
      const detail = `stmt_min=${stmtMin} < account_min=${existingMin} account=${accountId} layout=${opts.layoutId}`;
      await logSystem(source, "warn", "statement_predates_account_baseline: import BLOQUEADO", { detail, layoutId: opts.layoutId }, userId);
      return {
        status: "REVIEW_REQUIRED", written: 0,
        reply: `Este extrato é de um período ANTERIOR ao que já foi importado na sua conta ${bank}, cujo saldo já reflete esse histórico. Para não contar em dobro, ele não foi lançado. Importe sempre do mês mais antigo para o mais novo.`,
        reviewCode: "STATEMENT_PREDATES_BASELINE", reviewDetail: detail,
      };
    }
  }
  const { rows } = await exec<{ type: string; amount: number; category: string; description: string | null; date: string }>(
    `INSERT INTO public.transactions
       (user_id, type, category, description, amount, transaction_date, source, idempotency_key,
        occurred_at, occurred_time_precision, source_datetime_raw, imported_at, direction_evidence,
        balance_after, reconciliation_status, source_sequence, source_direction_raw,
        normalized_description, category_confidence, category_source, category_status, movement_class, document_id, account_id)
     SELECT $1::uuid, t.type::public.transaction_type, t.category, t.description, t.amount, t.tdate::date, 'whatsapp-foto', t.idem,
            t.occ::timestamptz, t.prec, t.raw, now(), t.dir, t.bal::numeric, t.recon, t.seq::int, t.rawdir,
            t.norm, t.conf::numeric, 'auto_rule', t.cstatus, t.mclass, $20::uuid, $21::uuid
     FROM unnest($2::text[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::numeric[], $13::text[], $14::int[], $15::text[], $16::text[], $17::numeric[], $18::text[], $19::text[])
          AS t(type, category, description, amount, tdate, idem, occ, prec, raw, dir, bal, recon, seq, rawdir, norm, conf, cstatus, mclass)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING type, amount::float AS amount, category, description, to_char(transaction_date, 'YYYY-MM-DD') AS date`,
    [userId, types, cats, descs, amounts, dates, idems, occs, precs, raws, dirs, bals, recons, seqs, rawdirs, norms, confs, cstatuses, mclasses, docId, accountId],
  );
  // ABERTURA da conta → o que faz o saldo do app BATER com o banco. A conta calcula
  // saldo = abertura + Σ(entradas − saídas) de TODOS os seus lançamentos. Para bater
  // com o saldo FINAL do extrato em QUALQUER layout, derivamos a abertura por
  // identidade: abertura = saldo_final_declarado − Σ(lançamentos). Assim funciona até
  // nos layouts sem "saldo inicial" explícito (PicPay/Itaú). Fallback: opening do
  // parser. Só quando a conta estava zerada (wasFresh) — reimport não reseta (a dedup
  // por idempotency_key evita duplicar; rows.length>0 garante que houve gravação).
  let openingApplied = false;
  const netAllCents = items.reduce((s, it) => s + (it.type === "income" ? 1 : -1) * Math.round(it.amount * 100), 0);
  const openingToApply =
    opts.finalBalance != null && Number.isFinite(opts.finalBalance)
      ? (Math.round(opts.finalBalance * 100) - netAllCents) / 100
      : (opts.openingBalance != null && Number.isFinite(opts.openingBalance) ? opts.openingBalance : null);
  // rows.length === items.length: TODOS os lançamentos entraram (import limpo em conta
  // nova). Inserção parcial (colisão de idempotency_key de import órfão anterior) NÃO
  // deriva abertura — senão embutiria no saldo lançamentos que não estão na conta.
  if (acct?.wasFresh && accountId && rows.length > 0 && rows.length === items.length && openingToApply != null) {
    const upd = await exec(
      `UPDATE public.accounts SET opening_balance = $2::numeric WHERE id = $1 AND opening_balance = 0`,
      [accountId, openingToApply],
    );
    openingApplied = (upd.rowCount ?? 0) > 0;
  }
  const done: StatementItem[] = rows.map((r) => ({
    type: r.type === "income" ? "income" : "expense",
    amount: Number(r.amount), category: r.category, description: r.description ?? "", date: r.date, time: null, direction_evidence: null, balance_after: null,
  }));
  if (done.length > 0) {
    await logSystem(source, "info", "Lançamentos registrados de nota/extrato",
      { count: done.length, kind, layoutId: opts.layoutId, granularity, recon_pass: reconPass, recon_conflict: reconConflict }, userId);
  }
  // Proveniência de extração no DOCUMENTO (§ "registrar parser, versão e evidências").
  // Parser = o layout que leu; versão = a do adapter; evidência = resumo da reconciliação.
  if (docId && opts.layoutId) {
    const parserVersion = REGISTRY.find((a) => a.id === opts.layoutId)?.version ?? null;
    const evidence = {
      granularity, opening_balance: opts.openingBalance ?? null,
      checkpoints: opts.checkpoints?.length ?? 0,
      recon_pass: reconPass, recon_conflict: reconConflict,
      items_detected: items.length, items_written: done.length,
      account_id: accountId, opening_applied: openingApplied,
      final_balance: opts.finalBalance ?? null, account_opening: openingApplied ? openingToApply : null,
    };
    await exec(
      `UPDATE public.documents SET extract_parser=$2, extract_parser_version=$3, extract_evidence=$4::jsonb WHERE id=$1`,
      [docId, opts.layoutId, parserVersion, JSON.stringify(evidence)],
    ).catch(() => {}); // proveniência é auxiliar — nunca derruba o commit financeiro
  }
  return { status: "COMPLETED", reply: confirmRegister(done, reconConflict, items.length), written: done.length };
}

/** Mensagem de REVIEW_REQUIRED — o arquivo foi guardado, mas NADA foi lançado no
 *  ledger (fail-closed). Nunca deixa o usuário sem explicação (evita o incidente). */
function reviewRequiredMessage(reason: string, filename: string): string {
  const guardado = `\n\nO arquivo (${filename}) ficou guardado em "Documentos" 📎 — nada foi lançado, pra não registrar errado.`;
  if (reason === "UNKNOWN_LAYOUT")
    return `📄 Recebi seu extrato, mas não reconheci com segurança o layout deste banco. Por segurança, não lancei nada automaticamente.${guardado}`;
  if (reason === "EXTRACTION_EMPTY")
    return `📄 Recebi o arquivo, mas não consegui extrair lançamentos dele. Confere se é um extrato/comprovante legível.${guardado}`;
  if (reason === "RECONCILIATION_CONFLICT")
    return `📄 Li seu extrato, mas os saldos não fecharam com os lançamentos (pode ter direção/valor ambíguo na leitura). Por segurança, NÃO lancei nada.${guardado}`;
  // UNCERTIFIED_LAYOUT
  return `📄 Reconheci o banco, mas esse layout ainda não está certificado para lançamento automático. Não registrei nada por segurança.${guardado}`;
}

/** 1 item = estilo "nota"; vários = resumo do extrato. conflicts = lançamentos
 *  cujo saldo do documento NÃO explicou a movimentação (a revisar; direção mantida). */
function confirmRegister(items: StatementItem[], conflicts = 0, total = 0): string {
  // 0 gravados no caminho COMPLETED = a barreira/reconciliação passou, mas TODOS os
  // lançamentos já constavam (idempotência por conteúdo) → não é erro, é "já importado".
  if (items.length === 0)
    return total > 0
      ? `✅ Esse extrato já estava registrado — os ${total} lançamentos já constavam, nada novo pra adicionar. Seu saldo já está em dia. 🧉`
      : `✅ Nada novo pra registrar — já estava tudo em dia. 🧉`;
  if (items.length === 1) {
    const d = items[0];
    const quem = d.description ? ` (${d.description})` : "";
    const dataTxt = d.date ? ` em ${ddmm(d.date)}` : "";
    if (d.type === "income") {
      return `📄 Li seu comprovante!${quem}\nEntrada de ${fmtBRL(d.amount)} em ${d.category}${dataTxt} registrada ✅\nO arquivo ficou guardado em "Documentos" 📎`;
    }
    return `📄 Li sua nota!${quem}\nGasto de ${fmtBRL(d.amount)} em ${d.category}${dataTxt} registrado ✅\nO comprovante ficou guardado em "Documentos" 📎`;
  }
  const linhas = [`✅ Registrei ${items.length} lançamentos do extrato:`, "", ...listLines(items), "", totalsLine(items)];
  if (conflicts > 0) linhas.push(`⚠️ ${conflicts} lançamento(s) com saldo divergente — vale conferir (a direção foi mantida pelo D/C do extrato).`);
  linhas.push(`Tudo guardado em "Documentos" 📎`);
  return linhas.join("\n");
}

// ---------- Pergunta REGISTRAR ou EXCLUIR (2+ lançamentos) ----------

// Legenda (caption) do anexo pedindo exclusão: "excluir", "apaga esses", etc.
const CAPTION_DELETE_RE = /\b(exclu\w*|apag\w*|remov\w*|delet\w*|tir\w*)\b/;
export function captionWantsDelete(caption?: string): boolean {
  return !!caption && CAPTION_DELETE_RE.test(normalize(caption));
}

// ---------- Casamento + exclusão em massa ----------

interface MatchResult { ids: string[]; matched: StatementItem[]; unmatched: number }

/** Casa cada lançamento lido (tipo + valor + data) com UMA transação existente do
 *  usuário (greedy, sem repetir). Itens sem data não são casados (segurança). */
async function matchTransactions(userId: string, items: StatementItem[]): Promise<MatchResult> {
  const dated = items.filter((i) => i.date);
  if (dated.length === 0) return { ids: [], matched: [], unmatched: items.length };
  const isos = dated.map((i) => i.date as string).sort();
  const { rows } = await query<{ id: string; type: string; amount: string; date: string }>(
    `SELECT id, type, amount, to_char(transaction_date, 'YYYY-MM-DD') AS date
     FROM public.transactions
     WHERE user_id = $1 AND transaction_date BETWEEN $2::date AND $3::date`,
    [userId, isos[0], isos[isos.length - 1]],
  );
  const buckets = new Map<string, string[]>(); // "tipo|centavos|data" → ids disponíveis
  for (const r of rows) {
    const key = `${r.type}|${cents(Number(r.amount))}|${r.date}`;
    const arr = buckets.get(key);
    if (arr) arr.push(r.id); else buckets.set(key, [r.id]);
  }
  const ids: string[] = [];
  const matched: StatementItem[] = [];
  let unmatched = 0;
  for (const it of items) {
    if (!it.date) { unmatched++; continue; }
    const arr = buckets.get(`${it.type}|${cents(it.amount)}|${it.date}`);
    if (arr && arr.length > 0) { ids.push(arr.shift() as string); matched.push(it); }
    else unmatched++;
  }
  return { ids, matched, unmatched };
}

/** DELETE físico em lote, sempre filtrado por user_id. Desvincula a fila antes
 *  (transaction_queue.transaction_id não tem FK). Devolve quantos saíram. */
async function deleteTransactions(userId: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  await query("UPDATE public.transaction_queue SET transaction_id = NULL WHERE transaction_id = ANY($1::uuid[])", [ids]).catch(() => {});
  const { rowCount } = await query("DELETE FROM public.transactions WHERE id = ANY($1::uuid[]) AND user_id = $2", [ids, userId]);
  return rowCount ?? 0;
}

/** Casa os lançamentos lidos com transações existentes e prepara a confirmação de
 *  EXCLUSÃO (estado stmt_confirm_delete). Chamado quando o usuário anexa o extrato
 *  com a legenda "excluir". Devolve a mensagem pedindo o SIM, ou o aviso de que
 *  nada bateu. */
export async function beginDeleteFlow(userId: string, phone: string, items: StatementItem[]): Promise<string> {
  const m = await matchTransactions(userId, items);
  if (m.ids.length === 0) {
    return "Não encontrei lançamentos no seu histórico que batam com esse extrato (talvez já tenham sido excluídos). Nada foi apagado. 🧉";
  }
  await setPendingState(userId, phone, "stmt_confirm_delete", { ids: m.ids, matched: m.matched, unmatched: m.unmatched });
  const restante = m.unmatched > 0
    ? `\n(${m.unmatched === 1 ? "1 lançamento do extrato não bateu" : `${m.unmatched} lançamentos do extrato não bateram`} com nada e será${m.unmatched === 1 ? "" : "o"} ignorado${m.unmatched === 1 ? "" : "s"}.)`
    : "";
  return [
    `⚠️ Vou EXCLUIR ${m.ids.length} lançamento(s) do seu histórico:`,
    "",
    ...listLines(m.matched),
    "",
    totalsLine(m.matched) + restante,
    "",
    "Isso não tem como desfazer. Responda *SIM* para confirmar ou *NÃO* para cancelar.",
  ].join("\n");
}

// ---------- Duplicados (mesclar) ----------

interface DupGroup { date: string; type: string; amount: number; description: string; ids: string[] }

/** Agrupa lançamentos IDÊNTICOS do usuário: mesma data + tipo + valor + descrição.
 *  (Extrato não tem hora, então o critério é data; created_at só ordena qual manter.) */
async function findDuplicateGroups(userId: string): Promise<DupGroup[]> {
  const { rows } = await query<{ date: string; type: string; amount: string; description: string | null; ids: string[] }>(
    `SELECT to_char(transaction_date, 'YYYY-MM-DD') AS date, type, amount, description,
            array_agg(id ORDER BY created_at) AS ids
     FROM public.transactions
     WHERE user_id = $1
     GROUP BY transaction_date, type, amount, description
     HAVING count(*) > 1
     ORDER BY count(*) DESC, transaction_date DESC
     LIMIT 100`,
    [userId],
  );
  return rows.map((r) => ({ date: r.date, type: r.type, amount: Number(r.amount), description: r.description ?? "", ids: r.ids }));
}

/** Procura duplicados e prepara a MESCLAGEM (manter 1 de cada grupo, remover as
 *  cópias). Salva estado stmt_confirm_dedup e pede confirmação SIM/NÃO. */
export async function beginDedupFlow(userId: string, phone: string): Promise<string> {
  const groups = await findDuplicateGroups(userId);
  if (groups.length === 0) {
    return "🔍 Procurei e não achei registros duplicados (mesma data, valor, descrição e tipo). Tá tudo certo! 🧉";
  }
  const toRemove: string[] = [];
  for (const g of groups) toRemove.push(...g.ids.slice(1)); // mantém o mais antigo de cada grupo
  await setPendingState(userId, phone, "stmt_confirm_dedup", { ids: toRemove });

  const linhas = [`🔎 Encontrei ${groups.length} grupo(s) de lançamentos IGUAIS (mesma data, valor e descrição):`, ""];
  for (const g of groups.slice(0, MAX_LINES)) {
    const sinal = g.type === "expense" ? "−" : "+";
    const quem = g.description ? ` (${g.description})` : "";
    linhas.push(`• ${ddmm(g.date)} ${sinal}${fmtBRL(g.amount)}${quem} — aparece ${g.ids.length}x`);
  }
  if (groups.length > MAX_LINES) linhas.push(`…e mais ${groups.length - MAX_LINES} grupo(s).`);
  linhas.push(
    "",
    "⚠️ Cuidado: lançamentos iguais PODEM ser reais (ex.: 2 corridas de Uber de R$ 32,90 no mesmo dia). Reenviar o mesmo extrato já *não* duplica (bloqueio por arquivo), então isso aqui é pra você REVISAR.",
    "",
    `Se tiver certeza que são repetições, responda *SIM* que eu mantenho 1 de cada e removo ${toRemove.length}. Senão, *NÃO*.`,
  );
  return linhas.join("\n");
}

// ---------- Resposta às pendências (chamado pelo router, antes do roteamento) ----------

const YES_RE = /\b(sim|isso|confirmo|confirmar|confirma|pode|apaga|apagar|exclui|excluir|ok|certo|isso mesmo|positivo|mescla|mesclar)\b/;
const NO_RE = /\b(nao|cancela|cancelar|deixa|para|negativo|desiste|desistir)\b/;

/**
 * Interpreta a resposta a uma confirmação de EXCLUSÃO pendente (SIM/NÃO). Retorna
 * a resposta pronta, ou null se a mensagem não é reconhecida (aí o router segue o
 * fluxo normal — nada é excluído por engano).
 */
export async function handlePendingStatementReply(
  source: string, userId: string, pending: PendingState, rawMessage: string,
): Promise<{ reply: string } | null> {
  const t = normalize(rawMessage);

  if (pending.state === "stmt_confirm_delete") {
    const ids = (pending.context.ids as string[]) ?? [];
    if (NO_RE.test(t)) {
      await clearPendingState(userId);
      return { reply: "Beleza, cancelei — não apaguei nada. 🧉" };
    }
    if (YES_RE.test(t)) {
      await clearPendingState(userId);
      const n = await deleteTransactions(userId, ids);
      await logSystem(source, "info", "Exclusão em massa via extrato", { count: n }, userId);
      if (n === 0) return { reply: "Esses lançamentos já não estavam mais lá. Nada foi apagado. 🧉" };
      return { reply: `🗑️ Pronto! Excluí ${n} lançamento(s) do seu histórico. O saldo já foi ajustado. ✅` };
    }
    return null; // resposta ambígua → não apaga; router segue o fluxo normal
  }

  if (pending.state === "stmt_confirm_dedup") {
    const ids = (pending.context.ids as string[]) ?? [];
    if (NO_RE.test(t)) {
      await clearPendingState(userId);
      return { reply: "Beleza, deixei os duplicados como estão. 🧉" };
    }
    if (YES_RE.test(t)) {
      await clearPendingState(userId);
      const n = await deleteTransactions(userId, ids);
      await logSystem(source, "info", "Mesclagem de duplicados", { removed: n }, userId);
      if (n === 0) return { reply: "Os duplicados já não estavam mais lá. Nada mudou. 🧉" };
      return { reply: `🧹 Pronto! Mesclei os duplicados: removi ${n} repetição(ões) e mantive 1 de cada. O saldo já foi ajustado. ✅` };
    }
    return null;
  }

  return null;
}

// ---------- Formatação compartilhada ----------

const MAX_LINES = 20;
function listLines(items: StatementItem[]): string[] {
  const linhas = items.slice(0, MAX_LINES).map((d) => {
    const sinal = d.type === "expense" ? "−" : "+";
    const quem = d.description ? ` (${d.description})` : "";
    const dt = d.date ? ` ${ddmm(d.date)}` : "";
    return `•${dt} ${sinal}${fmtBRL(d.amount)} em ${d.category}${quem}`;
  });
  if (items.length > MAX_LINES) linhas.push(`…e mais ${items.length - MAX_LINES}.`);
  return linhas;
}

function totalsLine(items: StatementItem[]): string {
  const entradas = items.filter((i) => i.type === "income").reduce((s, i) => s + i.amount, 0);
  const saidas = items.filter((i) => i.type === "expense").reduce((s, i) => s + i.amount, 0);
  return `Entradas: +${fmtBRL(entradas)}  ·  Saídas: −${fmtBRL(saidas)}`;
}
