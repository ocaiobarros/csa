// Definição ÚNICA de "classe efetiva" de um lançamento — a MESMA regra do
// dashboard (routes/transactions.ts, expressão MCLASS). Centralizar evita que
// orçamento, painel e relatórios mostrem números diferentes para a mesma
// categoria. `alias` = alias da tabela transactions na query (ex.: "t"); vazio
// quando a query não usa alias.
export function mclassExpr(alias = ""): string {
  const c = alias ? `${alias}.` : "";
  return `CASE
    WHEN ${c}category_status='needs_review' THEN 'needs_review'
    WHEN ${c}movement_class IN ('transfer','needs_review') THEN ${c}movement_class
    WHEN ${c}movement_class IN ('expense','income') THEN ${c}movement_class
    ELSE (CASE WHEN ${c}type='income' THEN 'income' ELSE 'expense' END) END`;
}

/** Condição de "despesa efetiva realizada do período" (idêntica ao dashboard):
 *  classe efetiva = expense E fora de planejados. */
export function realExpenseCond(alias = ""): string {
  const c = alias ? `${alias}.` : "";
  return `${c}status <> 'planned' AND ${mclassExpr(alias)} = 'expense'`;
}
