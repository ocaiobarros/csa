// Regressão PERMANENTE do parser ESTRUTURAL CAIXA-image (Incidente #3, fase final).
// PURO (texto OCR → itens), sem tesseract/PDF — testável no CI. Cobre os casos reais:
// D/C do VALOR colado ao número, "€" como OCR de "C", SALDO DIA/ANTERIOR como
// checkpoints (não lançamentos), saldo negativo (natureza D). O D/C do VALOR é
// POSICIONAL — a distinção valor-vs-saldo é estrutural, nunca semântica.
import { parseCaixaStructuralText } from "../src/ai/caixaImageStructural";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const cents = (v: number) => Math.round(v * 100);

// Amostra fiel do OCR real (tesseract por) do layout CAIXA.
const OCR = [
  "SALDO ANTERIOR R$ 0,00 €",
  "Lançamentos Nr. Doc Histórico/Complemento Favorecido CPF/CNPJ Valor Saldo",
  "29/01/2026 - 00:00:00 000000 SALDO DIA 0,00 195,65 C",         // checkpoint, não lançamento
  "29/01/2026 - 22:37:33 292237 PIX ENVIADO Sprbt Interactive **071.596/0*** 50,00 D 0,00",
  "29/01/2026 - 22:36:53 292236 PIX RECEBIDO Caio Barros Figuei ***.245.161*** 50,00 C 50,00 C",
  "06/06/2026 - 03:41:34 000000 CREDITO JUROS 0,23C 15.460,81 €",  // D/C colado + € no saldo
  "12/06/2026 - 02:48:24 000000 CREDITO JUROS 0,30 € 6.875,18 €",  // € = OCR de C na direção
  "28/04/2026 - 21:58:25 282158 PIX ENVIADO Caio Barros Figuei ***.245.161*** 61,49D 0,00", // D colado
  "25/01/2026 - 12:44:26 251244 PIX ENVIADO Cloud Payments Ip **255.881/0*** 107,06 D 1.694,19C", // saldo C colado
  "05/01/2026 - 10:00:00 010000 PIX ENVIADO Fulano **111.111/0*** 200,00 D 100,00 D", // saldo NEGATIVO (D)
].join("\n");

const r = parseCaixaStructuralText(OCR);
check(!!r, "parser retornou resultado");
if (r) {
  check(r.items.length === 7, `7 lançamentos (SALDO DIA/ANTERIOR excluídos) — obtido ${r.items.length}`);
  check(r.openingBalance === 0, "SALDO ANTERIOR → opening 0,00");
  check(r.checkpoints.length === 1 && r.checkpoints[0].key === "2026-01-29", "SALDO DIA → 1 checkpoint (não lançamento)");

  const dirs = r.items.map((i) => i.type);
  check(JSON.stringify(dirs) === JSON.stringify(["expense", "income", "income", "income", "expense", "expense", "expense"]),
    `direções posicionais corretas — obtido ${dirs.join(",")}`);

  const amts = r.items.map((i) => cents(i.amount));
  check(JSON.stringify(amts) === JSON.stringify([5000, 5000, 23, 30, 6149, 10706, 20000]),
    `amounts em centavos exatos — obtido ${amts.join(",")}`);

  check(cents(r.items[2].amount) === 23 && r.items[2].type === "income", "D/C colado ('0,23C') → 0,23 income");
  check(cents(r.items[3].amount) === 30 && r.items[3].type === "income", "'€' como C ('0,30 €') → 0,30 income");
  check(cents(r.items[4].amount) === 6149 && r.items[4].type === "expense", "D colado ('61,49D') → 61,49 expense");

  const bals = r.items.map((i) => cents(i.balance_after ?? 0));
  check(bals[6] === -10000, `saldo NEGATIVO por natureza D ('100,00 D') → -100,00 — obtido ${(bals[6] / 100).toFixed(2)}`);
  check(bals[0] === 0 && bals[1] === 5000 && bals[3] === 687518 && bals[5] === 169419, "saldos positivos (C/€) corretos");

  check(r.items.every((i) => i.direction_evidence === "structural_ocr_value_column"), "evidência = structural_ocr_value_column (§8)");
}

if (failed) { console.error(`\n${failed} teste(s) do PARSER ESTRUTURAL FALHARAM`); process.exit(1); }
console.log("\nPARSER ESTRUTURAL CAIXA-image (D/C posicional, checkpoints, saldo assinado): TODOS PASSARAM");
