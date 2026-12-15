// DRY-RUN de CERTIFICAÇÃO — roda a cadeia REAL (extração → direção → reconciliação)
// contra um documento, SEM escrever nada no ledger. É a ferramenta que transforma
// "parece certo" em números conferíveis contra o documento.
//
// Uso (na pasta server, com o env do serviço carregado):
//   set -a; source /etc/csa-infra/server.env; set +a
//   npx tsx test/certify.ts <arquivo.pdf|png> [layout_esperado]
//
// NÃO cria transações. O resultado só vira GOLDEN após conferência humana linha a
// linha contra o documento (nunca "OCR vira expected").
import { readFileSync } from "node:fs";
import { extractStatement } from "../src/ai/client";
import { reconcileByBalance, type ReconItem } from "../src/ai/reconciliation";
import { CATEGORY_NAMES } from "../src/whatsapp/parser";

(async () => {
  const path = process.argv[2];
  if (!path) { console.error("uso: tsx test/certify.ts <arquivo.pdf|png> [layout_esperado]"); process.exit(2); }
  const bytes = readFileSync(path);
  const mime = path.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/png";

  const ex = await extractStatement(bytes, mime, CATEGORY_NAMES);
  if (!ex) { console.error("FAIL: extração retornou null (IA desligada / arquivo grande / erro)."); process.exit(1); }
  const { items, openingBalance } = ex;

  const recon = reconcileByBalance(
    items.map<ReconItem>((it) => ({ amount: it.amount, type: it.type, balanceAfter: it.balance_after, sortKey: `${it.date ?? ""}T${it.time ?? "00:00:00"}` })),
    openingBalance,
  );
  const credits = items.filter((i) => i.type === "income");
  const debits = items.filter((i) => i.type === "expense");
  const sum = (a: { amount: number }[]) => Math.round(a.reduce((s, i) => s + i.amount, 0) * 100) / 100;
  const withTime = items.filter((i) => i.time).length;

  console.log("=== DRY-RUN DE CERTIFICAÇÃO (não escreve no ledger) ===");
  console.log("arquivo:               ", path);
  console.log("opening_balance:       ", openingBalance);
  console.log("transactions_detected: ", items.length);
  console.log("credits:               ", credits.length, "/ R$", sum(credits));
  console.log("debits:                ", debits.length, "/ R$", sum(debits));
  console.log("com hora / sem hora:   ", withTime, "/", items.length - withTime, "(sem hora → time_precision date)");
  console.log("reconciliation:        ", `PASS=${recon.pass} CONFLICT=${recon.conflict} NOT_AVAILABLE=${recon.notAvailable}`);
  console.log("statement_difference:   R$", recon.statementDiff, `(status ${recon.statementStatus})`);
  console.log("\n>>> Confira os totais e a direção contra o DOCUMENTO. Só então vira golden.");
  process.exit(0);
})().catch((e) => { console.error("ERRO:", e); process.exit(1); });
