// Regressão PERMANENTE do parser monetário pt-BR (TM-002).
// ANTES (bug): "1.500" -> 1.5 ; "10.000" -> 10 ; "R$ 1.500" -> 1.5 (1000x menor, silencioso).
// DEPOIS: fonte única em normalize.parseAmount; budgets/corrections/parser/cards/charges usam a mesma.
// Matriz do §27 do mandato de estabilização.
import { parseAmount } from "../src/whatsapp/normalize";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const eq = (input: string, expected: number | null) => {
  const got = parseAmount(input);
  check(got === expected, `parseAmount(${JSON.stringify(input)}) = ${got} (esperado ${expected})`);
};

// --- Núcleo do bug (milhar com ponto, sem decimais) ---
eq("1.000", 1000);
eq("1.500", 1500);
eq("10.000", 10000);
eq("R$ 1.500", 1500);
eq("gastei 1.500 no mercado", 1500);
eq("paguei 2.350 de aluguel", 2350);
eq("recebi 10.000", 10000);
eq("1.234.567", 1234567);

// --- Decimais com ponto (1-2 casas) NÃO viram milhar ---
eq("1.50", 1.5);
eq("10.00", 10);

// --- Formato BR com vírgula decimal e ponto de milhar ---
eq("1.234,56", 1234.56);
eq("1.500,25", 1500.25);
eq("R$ 1.500,25", 1500.25);
eq("1500,25", 1500.25);

// --- Simples ---
eq("1", 1);
eq("1,50", 1.5);
eq("10,00", 10);
eq("1500", 1500);

// --- "mil"/"k" ---
eq("gastei 3 mil", 3000);
eq("2k", 2000);

if (failed > 0) { console.error(`\n${failed} FALHA(S) na matriz monetária`); process.exit(1); }
console.log("\nOK — matriz monetária pt-BR (TM-002)");
