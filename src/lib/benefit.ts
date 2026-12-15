// Rótulo do benefício de cupom, 100% orientado aos DADOS do cupom (unidade +
// quantidade) com pluralização correta em pt-BR. NÃO deriva do nome do cupom,
// NÃO assume "2 meses". Fonte: benefit_unit + benefit_amount do backend.
export function benefitLabel(unit?: string, amount?: number): string {
  const n = amount ?? 0;
  if (unit === "day") return `${n} ${n === 1 ? "dia" : "dias"} grátis`;
  return `${n} ${n === 1 ? "mês" : "meses"} grátis`;
}
