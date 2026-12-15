import { describe, it, expect } from "vitest";
import { benefitLabel } from "./benefit";

// Regressão: o rótulo do benefício vem 100% dos dados do cupom (unidade+quantidade),
// com plural correto — NUNCA "2 meses" fixo, NUNCA derivado do nome do cupom.
describe("benefitLabel — orientado a dados, pluralização pt-BR", () => {
  it("BODAO / 1 mês → singular", () => {
    expect(benefitLabel("month", 1)).toBe("1 mês grátis");
  });
  it("CSA2MESES / 2 meses → plural", () => {
    expect(benefitLabel("month", 2)).toBe("2 meses grátis");
  });
  it("3 meses → plural", () => {
    expect(benefitLabel("month", 3)).toBe("3 meses grátis");
  });
  it("7 dias → plural em dias", () => {
    expect(benefitLabel("day", 7)).toBe("7 dias grátis");
  });
  it("1 dia → singular em dias", () => {
    expect(benefitLabel("day", 1)).toBe("1 dia grátis");
  });
  it("nunca assume 2 meses para um cupom de 1 mês", () => {
    const label = benefitLabel("month", 1);
    expect(label).not.toContain("2 meses");
    expect(label).toContain("1 mês");
  });
  it("botão de ativação usa o mesmo rótulo dinâmico", () => {
    expect(`Ativar ${benefitLabel("month", 1)}`).toBe("Ativar 1 mês grátis");
    expect(`Ativar ${benefitLabel("month", 2)}`).toBe("Ativar 2 meses grátis");
    expect(`Ativar ${benefitLabel("day", 7)}`).toBe("Ativar 7 dias grátis");
  });
});
