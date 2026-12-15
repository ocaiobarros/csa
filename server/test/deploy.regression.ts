// Regressão PERMANENTE do Incidente #2 (classe DEPLOY): o daemon de vida longa
// rodava CÓDIGO ANTIGO em memória porque install.sh nunca o reiniciava (só
// `enable --now`, NO-OP quando já ativo). Este teste é ESTÁTICO (lê o install.sh)
// e trava a garantia: build+migrate SÃO seguidos de restart explícito do worker,
// há gravação de BUILD_SHA e há gate de consistência de build. PURO, sem DB.
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

const sh = readFileSync(join(__dirname, "..", "..", "install.sh"), "utf8");
const idx = (s: string) => sh.indexOf(s);

// 1) O worker é reiniciado EXPLICITAMENTE (não só enable --now).
check(/systemctl\s+restart\s+csa-infra-worker\.service/.test(sh),
  "deploy: install.sh reinicia EXPLICITAMENTE csa-infra-worker.service (não fica stale)");

// 2) O restart do worker vem DEPOIS do build e das migrations (ordem segura).
const iBuild = idx("Compilando backend");
const iMigrate = idx("Aplicando migrations");
const iRestartWorker = idx("systemctl restart csa-infra-worker.service");
check(iBuild >= 0 && iMigrate > iBuild && iRestartWorker > iMigrate,
  "deploy: restart do worker ocorre DEPOIS de build+migrate (cutover ordenado)");

// 3) A API também é reiniciada explicitamente (processo de vida longa).
check(/systemctl\s+restart\s+csa-infra-api\.service/.test(sh),
  "deploy: install.sh reinicia EXPLICITAMENTE csa-infra-api.service");

// 4) Identidade de build: grava dist/BUILD_SHA a partir do git HEAD da fonte.
check(/git\s+-C\s+"\$SRC"\s+rev-parse\s+HEAD/.test(sh) && /dist\/BUILD_SHA/.test(sh),
  "deploy: grava dist/BUILD_SHA = git HEAD (identidade do build no processo)");

// 5) Gate de consistência: compara build rodando (API + worker) com o esperado e FALHA se divergir.
check(/\/api\/internal\/build/.test(sh) && /DEPLOY=FAIL/.test(sh),
  "deploy: gate pós-deploy compara build rodando x esperado e FALHA se stale");
check(/journalctl\s+-u\s+csa-infra-worker/.test(sh) && idx("DAEMON STALE") >= 0,
  "deploy: gate confirma o build do WORKER (detecta daemon stale) via log de startup");

if (failed) { console.error(`\n${failed} teste(s) de DEPLOY (Incidente #2) FALHARAM`); process.exit(1); }
console.log("\nDEPLOY (classe Incidente #2 — worker não fica stale): TODOS PASSARAM");
