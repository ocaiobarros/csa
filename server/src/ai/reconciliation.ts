// Reconciliação por SALDO — camada de VALIDAÇÃO independente e determinística.
// REGRA DE OURO: NUNCA altera a direção (que vem da estrutura). Só emite um
// status por lançamento e do extrato. Serve para DESCOBRIR erro de parser/OCR
// (ex.: banco mudou layout), não para escondê-lo. Pura, sem deps, O(N log N).

export type ReconStatus = "PASS" | "CONFLICT" | "NOT_AVAILABLE";

export interface ReconItem {
  amount: number;                 // valor absoluto (>0)
  type: "income" | "expense";     // direção ESTRUTURAL (autoridade — não muda aqui)
  balanceAfter: number | null;    // saldo após o lançamento, quando o documento traz
  sortKey: string;                // ordenação cronológica ASC, ex. "2026-08-03T09:55:18"
  balanceAffecting?: boolean;     // default true; false = não entra no delta de saldo
}

/** Contribuição sinalizada do item para o SALDO (0 se não afeta o saldo). */
const balanceDelta = (it: ReconItem): number =>
  it.balanceAffecting === false ? 0 : (it.type === "income" ? it.amount : -it.amount);

export interface ReconResult {
  statuses: ReconStatus[];        // um por item, na MESMA ordem de entrada
  pass: number;
  conflict: number;
  notAvailable: number;
  /** opening + créditos − débitos − closing. Esperado 0,00; null se faltar dado. */
  statementDiff: number | null;
  statementStatus: ReconStatus;   // reconciliação do documento inteiro (nível 3)
}

const cents = (n: number) => Math.round(n * 100);

// ============ CORREÇÃO DE DIREÇÃO PELA CADEIA DE SALDO (autoritativa) ============
// Classe de bug (incidente CAIXA-imagem): a IA/Vision transcreve o marcador D/C
// errado, invertendo a direção de alguns lançamentos. Mas a coluna SALDO (número)
// é lida de forma confiável e é a VERDADE do banco. Para layouts com balance_after
// por linha, a direção é DERIVADA do delta do saldo QUANDO ele confirma o valor
// (|Δsaldo| == amount) mas contradiz o sinal extraído. Correção DETERMINÍSTICA e
// AUDITÁVEL (evidence='balance_delta_authoritative'), nunca silenciosa. Não toca
// lançamentos cujo saldo não confirma exatamente o valor (aí o CONFLICT permanece).

export interface DirCorrectable {
  type: "income" | "expense";
  amount: number;
  balanceAfter: number | null;
  /** Direção literal crua da fonte (Vision/OCR) — preservada para auditoria. */
  sourceDirectionRaw?: string | null;
  directionEvidence?: string | null;
}

export interface DirDeriveResult {
  corrected: number;                       // linhas cuja direção crua foi corrigida
  invalid: number;                         // |Δsaldo| != amount → saldo NÃO confiável p/ direção
  chainChecked: number;                    // linhas com saldo derivável
  chainPass: number;                       // linhas onde |Δsaldo| == amount
  conflicts: { index: number; raw: string; canonical: string; amount: number }[];
}

/**
 * DIREÇÃO AUTORITATIVA pela cadeia de saldo — determinística, ANTES do ledger.
 * Encadeia na ORDEM DE ORIGEM (a array vem na ordem do documento; NÃO reordena por
 * timestamp — várias linhas podem ter o mesmo horário). Para cada linha com saldo:
 *   Δ = cents(balance_after) - cents(prev)   (inteiros, NUNCA float)
 *   se |Δ| == cents(amount):  Δ>0 → income, Δ<0 → expense  (evidência autoritativa)
 *   senão: BALANCE_DELTA_INVALID → NÃO força direção pelo saldo (mantém o marcador).
 * Preserva a direção crua (source_direction_raw) e registra conflitos — nunca esconde.
 */
export function correctDirectionsFromBalance(items: DirCorrectable[], openingBalance: number | null): DirDeriveResult {
  let prev = openingBalance;
  let corrected = 0, invalid = 0, chainChecked = 0, chainPass = 0;
  const conflicts: { index: number; raw: string; canonical: string; amount: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.balanceAfter == null) { continue; } // sem saldo → não deriva; prev inalterado
    if (prev != null) {
      chainChecked++;
      const delta = cents(it.balanceAfter) - cents(prev);   // centavos inteiros exatos
      const amt = cents(it.amount);
      if (amt > 0 && Math.abs(delta) === amt) {
        chainPass++;
        const canonical: "income" | "expense" = delta > 0 ? "income" : "expense";
        if (it.sourceDirectionRaw == null) it.sourceDirectionRaw = it.type; // preserva o cru
        if (canonical !== it.type) {
          conflicts.push({ index: i, raw: it.type, canonical, amount: it.amount });
          it.type = canonical;
          corrected++;
        }
        it.directionEvidence = "balance_delta_authoritative";
      } else {
        invalid++; // |Δ| != amount → saldo não confiável p/ esta linha; mantém marcador
      }
    }
    prev = it.balanceAfter;
  }
  return { corrected, invalid, chainChecked, chainPass, conflicts };
}

// ===================== MOTOR COM GRANULARIDADE EXPLÍCITA =====================
// O adapter DECLARA a granularidade — nada de heurística implícita.
//   TRANSACTION: saldo após cada lançamento (ex.: CAIXA, Bradesco).
//   DAY:         saldo por dia (ex.: Itaú "SALDO DO DIA", PicPay "Saldo ao final do dia").
//   BLOCK:       saldo por bloco/página.
//   STATEMENT:   só saldo inicial/final.
//   NONE:        documento não fornece saldo → nada é provável.
// Estados: PASS (dados suficientes e fecha) / CONFLICT (suficientes e diverge) /
// NOT_AVAILABLE (insuficientes). A ausência de saldo é NOT_AVAILABLE, NUNCA CONFLICT.

export type Granularity = "TRANSACTION" | "DAY" | "BLOCK" | "STATEMENT" | "NONE";

export interface BalanceCheckpoint { key: string; balance: number }

export interface ReconUnit {
  key: string;                 // data (DAY), id de bloco (BLOCK), "statement"
  status: ReconStatus;
  expectedDelta?: number;      // variação esperada pelos saldos-âncora (reais)
  actualDelta?: number;        // variação obtida somando os lançamentos (reais)
}

export interface ReconReport {
  granularity: Granularity;
  perItem: ReconStatus[];      // um por item (ordem de entrada)
  units: ReconUnit[];          // unidades provadas (dias/blocos/statement)
  pass: number;                // contagem na UNIDADE natural da granularidade
  conflict: number;
  notAvailable: number;
  overall: ReconStatus;        // PASS só se houve prova e nenhum CONFLICT
}

function dayOf(sortKey: string): string {
  return sortKey.slice(0, 10); // "YYYY-MM-DD"
}

/**
 * 2ª BARREIRA financeira: a reconciliação deve BLOQUEAR o commit?
 * BLOQUEIA sse houver CONFLICT (dados suficientes E a matemática diverge). NUNCA
 * bloqueia por NOT_AVAILABLE (dados insuficientes — política do layout decide).
 * Puro; a reconciliação continua VALIDATOR (bloqueia, não reescreve direção).
 */
export function reconciliationBlocks(report: { conflict: number }): boolean {
  return report.conflict > 0;
}

/**
 * Reconciliação declarativa por granularidade. NUNCA reescreve direção.
 * Para DAY/BLOCK verifica os DELTAS entre âncoras de saldo consecutivas
 * (não precisa de saldo de abertura): sum(lançamentos no intervalo) deve igualar
 * saldo[fim] − saldo[início]. Lançamento individual sem saldo próprio → NOT_AVAILABLE.
 */
export function reconcile(
  items: ReconItem[],
  granularity: Granularity,
  opts: { openingBalance?: number | null; checkpoints?: BalanceCheckpoint[] } = {},
): ReconReport {
  const n = items.length;
  const perItem: ReconStatus[] = new Array(n).fill("NOT_AVAILABLE");
  const openingBalance = opts.openingBalance ?? null;

  if (granularity === "NONE") {
    return { granularity, perItem, units: [], pass: 0, conflict: 0, notAvailable: n, overall: "NOT_AVAILABLE" };
  }

  if (granularity === "TRANSACTION") {
    const r = reconcileByBalance(items, openingBalance);
    const overall: ReconStatus = r.conflict > 0 ? "CONFLICT" : r.pass > 0 ? "PASS" : "NOT_AVAILABLE";
    return { granularity, perItem: r.statuses, units: [], pass: r.pass, conflict: r.conflict, notAvailable: r.notAvailable, overall };
  }

  if (granularity === "STATEMENT") {
    // Uma única unidade: opening + Σcréditos − Σdébitos == final declarado.
    const finalCp = opts.checkpoints?.[opts.checkpoints.length - 1];
    let signedSum = 0;
    for (const it of items) signedSum += balanceDelta(it);
    if (openingBalance == null || !finalCp) {
      return { granularity, perItem, units: [{ key: "statement", status: "NOT_AVAILABLE" }], pass: 0, conflict: 0, notAvailable: 1, overall: "NOT_AVAILABLE" };
    }
    const expected = finalCp.balance - openingBalance;
    const status: ReconStatus = cents(expected) === cents(signedSum) ? "PASS" : "CONFLICT";
    return { granularity, perItem, units: [{ key: "statement", status, expectedDelta: expected, actualDelta: signedSum }], pass: status === "PASS" ? 1 : 0, conflict: status === "CONFLICT" ? 1 : 0, notAvailable: 0, overall: status };
  }

  // DAY / BLOCK: verificação por deltas entre âncoras consecutivas.
  const keyOf = (it: ReconItem): string => granularity === "DAY" ? dayOf(it.sortKey) : it.sortKey;
  const sumByKey = new Map<string, number>(); // soma que AFETA saldo (reais) por chave
  for (const it of items) {
    const k = keyOf(it);
    sumByKey.set(k, (sumByKey.get(k) ?? 0) + balanceDelta(it));
  }
  const anchors = [...(opts.checkpoints ?? [])].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const orderedKeys = [...new Set([...sumByKey.keys(), ...anchors.map((a) => a.key)])].sort();

  const units: ReconUnit[] = [];
  let prevBal: number | null = openingBalance;
  let prevKey = ""; // exclusivo: intervalo (prevKey, cur]
  for (const a of anchors) {
    // soma dos lançamentos em todas as chaves no intervalo (prevKey, a.key]
    let actual = 0;
    for (const k of orderedKeys) if (k > prevKey && k <= a.key) actual += sumByKey.get(k) ?? 0;
    if (prevBal == null) {
      units.push({ key: a.key, status: "NOT_AVAILABLE", actualDelta: actual });
    } else {
      const expected = a.balance - prevBal;
      const status: ReconStatus = cents(expected) === cents(actual) ? "PASS" : "CONFLICT";
      units.push({ key: a.key, status, expectedDelta: Math.round(expected * 100) / 100, actualDelta: Math.round(actual * 100) / 100 });
    }
    prevBal = a.balance;
    prevKey = a.key;
  }

  const pass = units.filter((u) => u.status === "PASS").length;
  const conflict = units.filter((u) => u.status === "CONFLICT").length;
  const notAvailable = units.filter((u) => u.status === "NOT_AVAILABLE").length;
  const overall: ReconStatus = conflict > 0 ? "CONFLICT" : pass > 0 ? "PASS" : "NOT_AVAILABLE";
  return { granularity, perItem, units, pass, conflict, notAvailable, overall };
}

/**
 * Valida cada lançamento pela equação exata (ao centavo):
 *   saldo_anterior + signed_amount == saldo_posterior   (CREDIT +amount, DEBIT -amount)
 * que confere DIREÇÃO e VALOR juntos. Discordância → CONFLICT (jamais reescreve).
 * Sem saldo suficiente → NOT_AVAILABLE. Também reconcilia o documento inteiro.
 */
export function reconcileByBalance(items: ReconItem[], openingBalance: number | null): ReconResult {
  const n = items.length;
  const statuses: ReconStatus[] = new Array(n).fill("NOT_AVAILABLE");
  // Ordem cronológica ASC — independe de o documento ser ASC/DESC/agrupado.
  const order = items.map((_, i) => i).sort((a, b) =>
    items[a].sortKey < items[b].sortKey ? -1 : items[a].sortKey > items[b].sortKey ? 1 : a - b);

  let prev = openingBalance;
  let credits = 0, debits = 0;
  let closing: number | null = openingBalance;
  for (const idx of order) {
    const it = items[idx];
    if (it.type === "income") credits += it.amount; else debits += it.amount;
    const signed = it.type === "income" ? it.amount : -it.amount;
    if (it.balanceAfter == null || prev == null) {
      statuses[idx] = "NOT_AVAILABLE";
    } else {
      statuses[idx] = cents(prev + signed) === cents(it.balanceAfter) ? "PASS" : "CONFLICT";
    }
    if (it.balanceAfter != null) { prev = it.balanceAfter; closing = it.balanceAfter; }
  }

  let statementDiff: number | null = null;
  let statementStatus: ReconStatus = "NOT_AVAILABLE";
  if (openingBalance != null && closing != null && n > 0) {
    statementDiff = Math.round((openingBalance + credits - debits - closing) * 100) / 100;
    statementStatus = cents(statementDiff) === 0 ? "PASS" : "CONFLICT";
  }

  return {
    statuses,
    pass: statuses.filter((s) => s === "PASS").length,
    conflict: statuses.filter((s) => s === "CONFLICT").length,
    notAvailable: statuses.filter((s) => s === "NOT_AVAILABLE").length,
    statementDiff,
    statementStatus,
  };
}
