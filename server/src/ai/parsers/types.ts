// Tipos compartilhados dos parsers determinísticos text-first.
// Money: os parsers trabalham internamente em CENTAVOS (inteiro, exato) e
// expõem `amount`/`balanceAfter` em reais (número) só na fronteira, para casar
// com o StatementItem já usado no pipeline. Comparações financeiras usam centavos.

export type Direction = "income" | "expense";

export type BalanceGranularity =
  | "TRANSACTION" // saldo após cada lançamento
  | "DAY"         // saldo por dia (ex.: "SALDO DO DIA", "Saldo ao final do dia")
  | "BLOCK"       // saldo por bloco/página
  | "STATEMENT"   // só saldo inicial/final do extrato
  | "NONE";       // documento não fornece saldo

export interface ParsedItem {
  /** ISO date YYYY-MM-DD */
  date: string;
  /** HH:MM ou HH:MM:SS quando o layout fornece; senão null (precision date). */
  time: string | null;
  /** Valor positivo, em reais. Direção vem de `type`, nunca do sinal aqui. */
  amount: number;
  type: Direction;
  description: string;
  /** Número do documento (Docto.) — NUNCA é hora. */
  docNumber: string | null;
  /** Saldo após o lançamento, em reais; null quando o layout não dá por linha. */
  balanceAfter: number | null;
  /** Como a direção foi decidida (evidência estrutural). */
  directionEvidence: string;
  /**
   * Se o lançamento MOVE o saldo da conta. Default true. false para movimentos
   * que não tocam o saldo da carteira (ex.: PicPay "Com cartão" — pago pelo cartão
   * vinculado): são transações reais, mas não entram no delta de reconciliação DAY.
   */
  balanceAffecting?: boolean;
}

export interface ParsedStatement {
  layoutId: string;
  items: ParsedItem[];
  /** Saldo de abertura em reais, quando o documento fornece; senão null. */
  openingBalance: number | null;
  timePrecision: "second" | "minute" | "date";
  balanceGranularity: BalanceGranularity;
  /** Totais que o PRÓPRIO documento declara — prova independente do parser. */
  documentTotals?: { credit?: number; debit?: number; finalBalance?: number };
  /**
   * Âncoras de saldo por unidade (DAY/BLOCK): ex. "SALDO DO DIA" do Itaú,
   * "Saldo ao final do dia" do PicPay. key = data (YYYY-MM-DD) ou id do bloco.
   * Vazio quando a granularidade é TRANSACTION (saldo por linha) ou NONE.
   */
  checkpoints?: { key: string; balance: number }[];
  /** OK = extraiu lançamentos; EXTRACTION_EMPTY = layout reconhecido, 0 itens. */
  status: "OK" | "EXTRACTION_EMPTY";
}

/** Converte "1.234,56" (pt-BR) para centavos inteiros. */
export function brlToCents(s: string): number {
  const neg = /[-−]/.test(s);
  const digits = s.replace(/[^\d]/g, "");
  const c = parseInt(digits, 10) || 0;
  return neg ? -c : c;
}

/** Centavos → reais (número), exato até 2 casas. */
export function centsToBRL(c: number): number {
  return Math.round(c) / 100;
}
