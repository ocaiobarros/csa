// CANONICALIZAÇÃO DE EXTRATO-IMAGEM (Incidente #3). A Vision é probabilística:
// prova-se contra o golden que ACERTA linha e amount (0 erro) mas ERRA balance_after
// (classe dominante), às vezes o SALDO ANTERIOR e, raramente, o marcador D/C. A saída
// da Vision é OBSERVAÇÃO, não fato canônico. Este motor DETERMINÍSTICO decide ordem,
// cadeia, aritmética em centavos, evidência e reconciliação — a Vision não decide
// matemática (§24). Regras invioláveis:
//   • nunca inventa saldo; só reconstrói quando há SOLUÇÃO ÚNICA sustentada por
//     evidências independentes (vizinhos confiáveis concordam exatamente) (§9,§12);
//   • nunca corrige por descrição; nunca mexe em amount (evidência forte, §5);
//   • nunca "corrige pra bater" (sem brute-force de inversões) (§12);
//   • sem relaxar tolerância — centavos EXATOS;
//   • preserva SEMPRE o valor bruto (balance_raw / source_direction_raw) (§9,§11);
//   • ambíguo ⇒ UNRESOLVED ⇒ o gate bloqueia (fail-closed permanece) (§14,§26).
import type { StatementItem } from "./client";

const C = (v: number | null | undefined): number | null => (v == null ? null : Math.round(v * 100)); // reais→cents
const R = (c: number | null): number | null => (c == null ? null : c / 100);                          // cents→reais

export type EvidenceType =
  | "AMOUNT_EXTRACTED" | "RAW_DIRECTION_MARKER" | "BALANCE_OBSERVATION" | "BALANCE_CHECKPOINT"
  | "STRUCTURAL_POSITION" | "CHAIN_DERIVED_BALANCE" | "CHAIN_DERIVED_DIRECTION";

export type BalanceState = "UNVALIDATED" | "CORROBORATED" | "RECONSTRUCTED" | "CONFLICT";
export type Orientation = "ASC" | "DESC" | "UNKNOWN";

export interface Checkpoint {
  type: "OPENING_BALANCE" | "DAILY_BALANCE" | "CLOSING_BALANCE";
  valueCents: number; date: string | null; state: "OBSERVED" | "CORROBORATED" | "SUSPECT" | "DERIVED";
}

export interface CanonNode {
  visualSeq: number; canonicalSeq: number;
  amountCents: number;
  rawDirection: "income" | "expense"; canonicalDirection: "income" | "expense";
  directionEvidence: string; directionAuditConflict: boolean;
  balanceRawCents: number | null; balanceCanonicalCents: number | null;
  balanceEvidence: EvidenceType | null; balanceState: BalanceState;
  date: string | null; time: string | null;
}

export interface CanonResolution {
  rawBalanceObservations: number; reconstructedBalances: number;
  rawDirectionConflicts: number; canonicalDirectionCorrections: number;
  checkpointCount: number; unresolvedObservations: number;
}
export interface CanonResult {
  orientation: Orientation;
  nodes: CanonNode[];                 // em ORDEM CANÔNICA (financeira)
  checkpoints: Checkpoint[];
  reconciliation: { pass: number; conflict: number; unresolved: number; overall: "PASS" | "CONFLICT" | "NOT_AVAILABLE" };
  resolution: CanonResolution;
}

const signed = (dir: "income" | "expense", amt: number): number => (dir === "income" ? amt : -amt);
const flip = (d: "income" | "expense"): "income" | "expense" => (d === "income" ? "expense" : "income");

/**
 * §1: determina a orientação FÍSICA do documento (ASC/DESC) pelas datas na ordem
 * visual (array). Não infere de forma frágil linha a linha — decide uma vez para o doc.
 */
export function detectOrientation(items: { date: string | null }[]): Orientation {
  let asc = 0, desc = 0;
  const d = items.map((it) => it.date).filter(Boolean) as string[];
  for (let i = 1; i < d.length; i++) { if (d[i] > d[i - 1]) asc++; else if (d[i] < d[i - 1]) desc++; }
  if (asc === 0 && desc === 0) return "UNKNOWN";
  return desc > asc ? "DESC" : "ASC";
}

/**
 * §1: ordem CANÔNICA FINANCEIRA a partir da ordem VISUAL + orientação explícita.
 * Cronológica ASC por (data,hora); no empate (mesma data sem hora — comum no CAIXA),
 * usa a orientação: num doc DESC o topo é o MAIS RECENTE, então dentro do dia a ordem
 * financeira é o INVERSO da visual. Retorna os índices visuais em ordem canônica.
 */
export function canonicalOrder(items: { date: string | null; time: string | null }[], orientation: Orientation): number[] {
  const idx = items.map((_, i) => i);
  const key = (i: number) => `${items[i].date ?? "9999-99-99"}T${items[i].time ?? ""}`;
  return idx.sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (ka !== kb) return ka < kb ? -1 : 1;
    // empate (mesma data/hora): desempata pela orientação física
    return orientation === "DESC" ? b - a : a - b;
  });
}

/**
 * Núcleo: recebe os itens da Vision (ordem VISUAL) + opening observado; devolve os
 * nós em ORDEM CANÔNICA com direção/saldo canônicos, checkpoints e a reconciliação
 * DETERMINÍSTICA sobre a cadeia canônica. Só resolve ruído com solução ÚNICA.
 */
export function canonicalizeStatement(items: StatementItem[], openingBalanceReais: number | null): CanonResult {
  const orientation = detectOrientation(items);
  const order = canonicalOrder(items, orientation);
  const n = order.length;

  const nodes: CanonNode[] = order.map((vi, ci) => {
    const it = items[vi];
    return {
      visualSeq: vi, canonicalSeq: ci,
      amountCents: C(it.amount) ?? 0,
      rawDirection: it.type, canonicalDirection: it.type,
      directionEvidence: it.direction_evidence ?? "raw_direction_marker", directionAuditConflict: false,
      balanceRawCents: C(it.balance_after), balanceCanonicalCents: C(it.balance_after),
      balanceEvidence: it.balance_after == null ? null : "BALANCE_OBSERVATION",
      balanceState: "UNVALIDATED", date: it.date, time: it.time,
    };
  });

  // opening é OBSERVAÇÃO (checkpoint), não autoridade cega (§7)
  let openingCents = C(openingBalanceReais);
  let openingState: Checkpoint["state"] = openingCents == null ? "OBSERVED" : "OBSERVED";

  const bal = (k: number): number | null => nodes[k].balanceCanonicalCents;
  const sgn = (k: number): number => signed(nodes[k].canonicalDirection, nodes[k].amountCents);
  // elo k: prev(k) + signed(k) == bal(k). prev(0)=opening; prev(k>0)=bal(k-1).
  const prevOf = (k: number): number | null => (k === 0 ? openingCents : bal(k - 1));
  const linkOk = (k: number): boolean => { const p = prevOf(k), b = bal(k); return p != null && b != null && p + sgn(k) === b; };

  let directionCorrections = 0, reconstructed = 0;

  // Fixpoint conservador: (1) direção por cadeia quando 1 elo falha e o vizinho passa;
  // (2) reconstrução de saldo isolado quando os DOIS elos falham e os vizinhos
  // confiáveis concordam num único valor. Vizinho "confiável" = seu elo EXTERNO passa.
  for (let iter = 0; iter < n + 2; iter++) {
    let changed = false;

    // (1) DIREÇÃO POR CADEIA (§10,§11): elo k falha, elo k+1 passa (saldo de k certo),
    // e inverter a direção de k FECHA o elo k contra um prev confiável ⇒ D/C era erro.
    for (let k = 0; k < n; k++) {
      if (nodes[k].balanceCanonicalCents == null) continue;
      const p = prevOf(k); if (p == null) continue;
      const nextPasses = k + 1 >= n ? true : linkOk(k + 1); // k é corroborado pela frente
      if (!linkOk(k) && nextPasses) {
        const flipped = signed(flip(nodes[k].canonicalDirection), nodes[k].amountCents);
        if (p + flipped === nodes[k].balanceCanonicalCents) {
          // prev confiável? seu elo externo tem de fechar (ou ser o opening corroborado)
          const prevTrusted = k === 0 ? (openingCents != null) : linkOk(k - 1) || nodes[k - 1].balanceState === "CORROBORATED";
          if (prevTrusted) {
            nodes[k].canonicalDirection = flip(nodes[k].canonicalDirection);
            nodes[k].directionEvidence = "chain_derived_direction";
            nodes[k].directionAuditConflict = true;
            directionCorrections++; changed = true;
          }
        }
      }
    }
    if (changed) continue;

    // (1b) OPENING SUSPEITO (§7,§20B,§34F): elo 0 falha mas o nó 0 é corroborado pela
    // frente ⇒ o opening observado é o suspeito. Deriva opening da cadeia (não corrompe).
    if (n > 0 && openingCents != null && bal(0) != null && !linkOk(0) && (n === 1 || linkOk(1))) {
      const derived = bal(0)! - sgn(0);
      if (derived !== openingCents) { openingCents = derived; openingState = "SUSPECT"; changed = true; }
    }
    if (changed) continue;

    // (2) RECONSTRUÇÃO DE SALDO ISOLADO (§8,§9): os DOIS elos de k falham; os vizinhos
    // (k-1 e k+1) são confiáveis (elos externos fecham) e as derivações independentes
    // (pela frente e por trás) CONCORDAM ⇒ único valor exato ⇒ reconstrói.
    for (let k = 0; k < n; k++) {
      if (nodes[k].balanceState === "RECONSTRUCTED") continue;
      if (k - 1 < 0 || k + 1 >= n) continue;                 // bordas tratadas por checkpoint
      const bPrev = bal(k - 1), bNext = bal(k + 1);
      if (bPrev == null || bNext == null || bal(k) == null) continue;
      if (linkOk(k) || linkOk(k + 1)) continue;              // precisa dos DOIS elos falhando
      const outerPrevOk = k - 1 === 0 ? (openingCents != null && linkOk(0)) : linkOk(k - 1);
      const outerNextOk = k + 2 >= n ? true : linkOk(k + 2);
      if (!outerPrevOk || !outerNextOk) continue;            // vizinhos precisam ser confiáveis
      const rPrev = bPrev + sgn(k);                          // deriva B[k] por trás
      const rNext = bNext - signed(nodes[k + 1].canonicalDirection, nodes[k + 1].amountCents); // e pela frente
      if (rPrev === rNext) {                                 // SOLUÇÃO ÚNICA corroborada
        nodes[k].balanceCanonicalCents = rPrev;
        nodes[k].balanceEvidence = "CHAIN_DERIVED_BALANCE";
        nodes[k].balanceState = "RECONSTRUCTED";
        reconstructed++; changed = true;
      }
    }
    if (!changed) break;
  }

  // Reconciliação DETERMINÍSTICA final sobre a cadeia canônica (centavos exatos).
  let pass = 0, conflict = 0, unresolved = 0;
  for (let k = 0; k < n; k++) {
    const p = prevOf(k), b = bal(k);
    if (b == null || p == null) { unresolved++; nodes[k].balanceState = nodes[k].balanceState === "RECONSTRUCTED" ? "RECONSTRUCTED" : "UNVALIDATED"; continue; }
    if (p + sgn(k) === b) { pass++; if (nodes[k].balanceState !== "RECONSTRUCTED") nodes[k].balanceState = "CORROBORATED"; }
    else { conflict++; nodes[k].balanceState = "CONFLICT"; }
  }
  const overall: "PASS" | "CONFLICT" | "NOT_AVAILABLE" = conflict > 0 ? "CONFLICT" : pass > 0 ? "PASS" : "NOT_AVAILABLE";

  // Checkpoints modelados (§6): opening + closing derivado quando confiável.
  const checkpoints: Checkpoint[] = [];
  if (openingCents != null) checkpoints.push({ type: "OPENING_BALANCE", valueCents: openingCents, date: nodes[0]?.date ?? null, state: openingState === "SUSPECT" ? "DERIVED" : (n > 0 && linkOk(0) ? "CORROBORATED" : "OBSERVED") });
  if (n > 0 && bal(n - 1) != null && overall === "PASS") checkpoints.push({ type: "CLOSING_BALANCE", valueCents: bal(n - 1)!, date: nodes[n - 1].date, state: "CORROBORATED" });

  const rawDirConflicts = nodes.filter((x) => x.directionAuditConflict).length;
  const resolution: CanonResolution = {
    rawBalanceObservations: nodes.filter((x) => x.balanceRawCents != null).length,
    reconstructedBalances: reconstructed,
    rawDirectionConflicts: rawDirConflicts,
    canonicalDirectionCorrections: directionCorrections,
    checkpointCount: checkpoints.length,
    unresolvedObservations: conflict + unresolved,
  };

  return { orientation, nodes, checkpoints, reconciliation: { pass, conflict, unresolved, overall }, resolution };
}

/** Aplica o resultado canônico de volta aos StatementItem (ordem VISUAL preservada),
 *  setando type/direction_evidence/balance_after canônicos. NUNCA apaga o raw: devolve
 *  também os campos de auditoria por índice visual. */
export function applyCanonical(items: StatementItem[], res: CanonResult): { rawDirectionRaw: (string | null)[]; balanceRaw: (number | null)[] } {
  const rawDirectionRaw: (string | null)[] = items.map((it) => it.type);
  const balanceRaw: (number | null)[] = items.map((it) => it.balance_after);
  for (const node of res.nodes) {
    const it = items[node.visualSeq];
    it.type = node.canonicalDirection;
    it.direction_evidence = node.directionEvidence;
    it.balance_after = R(node.balanceCanonicalCents);
  }
  return { rawDirectionRaw, balanceRaw };
}
