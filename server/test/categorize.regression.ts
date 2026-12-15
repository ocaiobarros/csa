// Regressão PERMANENTE da classificação (Fase 1). PURO. Trava as decisões:
// merchant específico → alta confiança/auto; PIX a pessoa/genérico → needs_review
// (nunca categoria errada nem Outros mudo); sem match → needs_review. Determinístico.
import { classify } from "../src/ai/categorize";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

const cases: [string, "income" | "expense", string, string][] = [
  ["PIX ENVIADO Uber do Brasil Tec ***", "expense", "Transporte", "auto"],
  ["PIX ENVIADO Ifood.com Agencia ***", "expense", "Alimentação", "auto"],
  ["PIX ENVIADO Amazon.com.br ***", "expense", "Compras", "auto"],
  ["PAG BOLETO IBC Cartoes Caixa Visa ***", "expense", "Contas", "auto"],
  ["PIX ENVIADO Barbearia 011 ***", "expense", "Beleza", "auto"],
  ["PIX ENVIADO Auto Posto Trokar ***", "expense", "Transporte", "auto"],
];
for (const [desc, type, cat, status] of cases) {
  const c = classify(desc, type as "income" | "expense");
  check(c.category === cat && c.status === status && c.movementClass === type && c.confidence >= 0.8, `merchant "${desc.slice(0, 24)}" → ${cat}/${status}/${type} (obtido ${c.category}/${c.status}/${c.movementClass})`);
}

// §5 TRANSFERÊNCIA entre contas próprias: nome do titular nos 2 lados → transfer/auto
{
  const t = classify("PIX ENVIADO Caio Barros Figuei ***", "expense", { ownerName: "Caio Barros Figueiredo" });
  check(t.movementClass === "transfer" && t.status === "auto" && t.matchedRule === "own_account_name", "§5: PIX pra si mesmo → transfer/auto (evidência forte: nome do titular)");
  // sem o nome do titular NÃO vira transfer (sem prova → revisão)
  const noOwner = classify("PIX ENVIADO Caio Barros Figuei ***", "expense");
  check(noOwner.movementClass === "needs_review", "§5: sem prova de conta própria → needs_review (não marca transfer)");
  // pessoa DIFERENTE do titular não é transfer, mesmo com ownerName setado
  const other = classify("PIX RECEBIDO Maria Jesuita Teno ***", "income", { ownerName: "Caio Barros Figueiredo" });
  check(other.movementClass === "needs_review", "§5: PIX de OUTRA pessoa → needs_review (não é conta própria)");
}

// §2 PIX a pessoa / genérico → needs_review, "PIX / Transferência", nunca gasto/receita
{
  const p = classify("PIX RECEBIDO Maria Jesuita Teno ***", "income");
  check(p.category === "PIX / Transferência" && p.status === "needs_review" && p.movementClass === "needs_review" && p.confidence < 0.8, "§2: PIX a pessoa → PIX/Transferência, needs_review");
}

// §4 transfer NÃO é expense nem income (não infla consumo)
{
  const t = classify("PIX ENVIADO Caio Barros ***", "expense", { ownerName: "Caio Barros Figueiredo" });
  check(t.movementClass !== "expense" && t.movementClass !== "income", "§4: transfer não conta como expense/income (fora do consumo)");
}

// Sem nenhum match → needs_review, NUNCA Outros silencioso aplicado
{
  const o = classify("DEBITO AUTORIZADO", "expense");
  check(o.category === "Outros" && o.status === "needs_review", "sem match → Outros/needs_review (não aplica cego)");
}

// Determinismo
{
  const a = classify("PIX ENVIADO Ifood.com ***", "expense");
  const b = classify("PIX ENVIADO Ifood.com ***", "expense");
  check(a.category === b.category && a.confidence === b.confidence && a.movementClass === b.movementClass, "determinístico (2 chamadas idênticas)");
}
check(classify("PIX ENVIADO Uber ***", "expense").source === "auto_rule", "source = auto_rule por padrão");

// REGRA DO USUÁRIO tem precedência sobre as globais (Fase 2.5)
{
  const rules = [{ pattern: "sprbt interactive", category: "Lazer", movementClass: "expense" as const }];
  const c = classify("PIX ENVIADO Sprbt Interactive ***", "expense", { userRules: rules });
  check(c.category === "Lazer" && c.source === "user_rule" && c.status === "confirmed" && c.confidence === 1.0, "regra do usuário > global (Sprbt → Lazer, confirmed)");
  // regra do usuário vence até merchant conhecido, se casar
  const over = classify("PIX ENVIADO Uber do Brasil ***", "expense", { userRules: [{ pattern: "uber", category: "Freelance", movementClass: "expense" }] });
  check(over.category === "Freelance" && over.source === "user_rule", "regra do usuário sobrepõe merchant global");
  // sem regra casando → volta ao comportamento normal
  const none = classify("PIX ENVIADO Uber do Brasil ***", "expense", { userRules: rules });
  check(none.category === "Transporte" && none.source === "auto_rule", "regra que não casa não interfere");
}

if (failed) { console.error(`\n${failed} teste(s) de CATEGORIZAÇÃO FALHARAM`); process.exit(1); }
console.log("\nCATEGORIZAÇÃO (merchant→auto, PIX/dúvida→review, sem-match→review, determinístico): TODOS PASSARAM");
