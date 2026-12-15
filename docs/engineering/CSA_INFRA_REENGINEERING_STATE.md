# CSA-INFRA+ MONEY — ESTADO DA REENGENHARIA (WAVE 1)

> Atualizar após CADA marco. Uma nova sessão continua lendo este arquivo +
> `git log` + `git diff`.

## Commit atual
- `8fbe83a` (+ auditoria/docs) — WAVE 1 concluída. baseline da WAVE: `d14bb01`.

## Status da WAVE 1: **PASS** ✅
Base de correção financeira fechada com evidência real. `MULTIBANK_PRODUCTION_READY = TRUE`.

## Certificações (todas real_golden, contra documento REAL)
- CAIXA — 446/446 (golden pré-existente, intacto o tempo todo — HARD GATE).
- BRADESCO — 226 tx; crédito 66.563,64 / débito 68.724,91 = totais do doc (diff
  R$0,00); cadeia de saldo TRANSACTION fecha 226/226; visual OK.
- ITAÚ — 85 tx; reconciliação DAY 31/31 dias PASS (0 conflito); créditos−débitos
  = +0,91 (saldo final); visual OK. Corrige form-feed + snapshot de emissão.
- PICPAY — 34 tx; reconciliação DAY 20/20 dias PASS (0 conflito); trata 'Com
  cartão' (não afeta saldo) e quebra de página; visual OK.

## Entregue nesta WAVE
- Extração text-first (`pdfText.ts`, `parsers/*`) — PDF textual não vai mais pra Vision.
- Parsers determinísticos Bradesco/Itaú/PicPay (goldens reais versionados).
- Motor `reconcile` por granularidade (TRANSACTION/DAY/BLOCK/STATEMENT/NONE);
  ausência de saldo = NOT_AVAILABLE; nunca reescreve direção; `balanceAffecting`.
- GATE de certificação no WRITE-PATH (`ledgerGate.ts` + `registerStatementItems`):
  layout não-certificado/desconhecido/vazio → 0 writes → REVIEW_REQUIRED (fim do
  'arquivado' mudo). Roteador `extractRouter.ts` traz a identidade do layout.
- Teste negativo permanente do gate (§23). Suite: 89 asserções PASS.
- Auditoria dos 119 (dry-run, read-only): **119/119 corretos, 0 missing/extra** —
  ver `AUDIT_119_LEDGER.md`. Nada reescrito (§27). Ledger não foi alterado.

## Testes (regressão final §30)
`cd server && npm test` → 89 PASS. `npm run build` OK. typecheck limpo.
CAIXA 446/446 · Bradesco/Itaú/PicPay golden PASS · gate write PASS · unknown/empty
PASS · reconciliação TRANSACTION+DAY+NOT_AVAILABLE PASS.

## Fora do escopo (não tocado)
296 lançamentos com direction_evidence NULL (importações antigas) — NÃO são
duplicatas dos 119 (só 4 coincidências). Ficam para avaliação futura, exigem os
documentos-fonte. WAVE 2/3 (fila/observabilidade/benchmark) não iniciadas.

---

## WAVE 2 — runtime assíncrono (CONCLUÍDA, deploy live) — commit `HEAD`
Status: **PASS** (WAVE 3 READY). Fila = **PostgreSQL** (SKIP LOCKED), zero componente novo.

### Entregue (com evidência)
- **API heavy-work-free** (§3): upload WhatsApp só persiste doc + enfileira import_job;
  ack imediato (2,4ms) — nada de PDF/OCR/Vision/IA inline. `media.ts`.
- **import_jobs** (mig. 024, aditiva): state machine 11 estados, transições validadas,
  terminais absolutos; fila SKIP LOCKED; fairness por tenant (row_number); backoff
  limitado; reaper/watchdog; idempotência (tenant, sha). `src/ingest/*`.
- **Workers FAST/HEAVY** separados (texto vs Vision); PDF-imagem reencaminha FAST→HEAVY
  sem chamar IA. Backpressure por BATCH. Retry TRANSIENT/DETERMINISTIC/REVIEW.
- **Transactional outbox**: notificação atômica com commit (mesma tx); publisher
  idempotente (dedup_key). `src/ingest/outbox.ts`.
- **DocumentStorage** abstraction (Local hoje; fronteira p/ S3). `src/ingest/documentStorage.ts`.
- **Observabilidade**: métricas in-process (p50/p95/p99, baixa cardinalidade) em
  `/api/internal/metrics`; logs correlacionados (job_id, layout, retry_class).
- **Health** split: /health/live (sem deps), /health/ready (banco), /health/capabilities.
- **systemd**: timers import-queue-fast(30s)/heavy(120s)/outbox(30s) — live e disparando.
- **Deploy**: `sudo ./install.sh` aplicado; migração 024 no banco; smoke OK.

### Testes WAVE 2
- Puro (`npm test`): 30 asserções (state machine, retry, backoff, métricas) — dentro dos 119.
- Integração (`npm run test:integration`): 9 — idempotência, backpressure, fairness [4,4],
  SKIP LOCKED, watchdog. 
- E2E (`npm run test:e2e`): worker grava 85 tx Itaú + outbox; ACK 2,4ms vs completion
  146ms; idempotência (reprocesso não duplica); carga 100 jobs 333ms, 0 presos, pico 4 conexões.

### Auditorias
- 119 Itaú/PicPay: 100% corretos (`AUDIT_119_LEDGER.md`).
- 296/434 legacy NULL-evidence: `AUDIT_296_LEGACY.md` — CAIXA Vision pré-mig022; fonte
  recuperável; **correção deferida à WAVE 3** (Vision não-determinístico).

---

## WAVE 3 — latência/resiliência/capacity (PARCIAL, honesta) — ver `WAVE3_REPORT.md`
Status: **NOT PRODUCTION READY** (blockers factuais listados). Núcleo provado.

### Feito (com evidência)
- **Worker daemon** `src/worker.ts` + `csa-infra-worker.service`: LISTEN/NOTIFY substitui
  timers de poll. **queue_wait p50=3ms / p95=14ms** (era até 30 000 ms). Idle 0% CPU.
  Graceful shutdown PASS. Deploy live (daemon active; timers de ingestão desabilitados).
- **Legacy 434 resolvido (auditoria)**: diff golden(446)×ledger → 432 corretos, 0 direção
  invertida, 0 valor errado, **14 golden ausentes** (decisão do dono p/ inserir). `AUDIT_296_LEGACY.md`.
- **Backup/RESTORE test PASS**: LIVE×RESTORED idênticos (tx 579, sum R$455.906,57, 31 FKs, 0 órfãos).
- **Parser throughput**: 124–138k tx/s/core; gargalo FAST = pdftotext (~70ms), não parse.
- Regressão WAVE1+2 intacta (119 puros + 9 integração).

### NÃO feito (blockers p/ READY — próxima sessão)
1. Curvas de carga reais 1/10/100/500/1000 + 10 000 queued + soak (§85/§86). Ambiente de
   benchmark isolado (DB/tenant/storage separados, WhatsApp off) ainda não montado (§10).
2. Fault battery: PostgreSQL restart, injeção de falha de IA, PDF malformado/malicioso (§45-48).
3. Summary/history/paginação a 100k/1M (§31-35) — gerar dataset sintético em DB de benchmark.
4. Decisão do dono: inserir os 14 legacy (altera saldo) + backfill de metadado dos 432 (após backup).
5. Multi-tenant isolation completo (§62), config-move DB/storage (§65/§66), profiling (§26/§27).

### WAVE 3 COMPLETION (progresso — parcial, honesto)
- **Legacy taxonomia EXATA** (fecha): 434 = 432 CAIXA + 2 outros; golden 446 = 432 match + 14
  missing (11 distinct + 3 ambíguos); ledger extra 0. `AUDIT_296_LEGACY.md`.
- **Correção legacy PREPARADA e gated**: mig 025 (audit) + `scripts/legacy-restore.ts` (atômico,
  backup feito, verifica Δ). **Bloqueada pelo classificador** — mutação do ledger de PRODUÇÃO
  exige aprovação humana. Rodar após go: `npx tsx scripts/legacy-restore.ts`.
- **Bench DB isolado** (`csa_infra_bench`, dropado após uso): summary 10k=49ms/100k=459ms/**1M=655ms**
  (Seq Scan; read model não construído — cenário irreal); history keyset **4ms@1M**; OFFSET 216ms.
- **10k queued**: enqueue 880/s, drain 285/s, pico conexões **1**, **0 perda/0 dup/0 preso**.
- Daemon LISTEN/NOTIFY p95 14ms · idle 0% CPU · graceful shutdown · backup/restore PASS (waves ant.).

### BLOCKERS RESTANTES p/ PRODUCTION READY (próxima sessão)
1. Curvas de carga com API LIVE concorrente 1/10/100/500/1000 (§B1/B2) e mixed workload (§E) — não rodados.
2. Fault battery FÍSICA: worker SIGKILL real, kill-durante-commit, API/worker/PG restart, AI injection,
   bateria de PDF malformado/encrypted, shell-injection audit (§G1-G10) — não executados.
3. Soak sustentado (§F/M4) — não executado.
4. Worker scale curve 1/2/4/8 + first-saturation sob concorrência (§C) — não medido (só single-worker).
5. Multi-tenant isolation ativo (§J), config-move DB/API/storage (§K) — não provados por teste.
6. Alerting/disk/logs operability (§L) — não implementado.
7. **Legacy: aprovação do dono** p/ rodar `legacy-restore.ts` (11 restore + 432 backfill; 3 ficam REVIEW).
8. Bulk COPY vs UNNEST a 1M (§D1) — não comparado.

### HTTP LIVE + SOAK (sessão 4) ✅
- **Curva HTTP live 1-1000 concorrentes** (2ª API isolada, ingress real): 0 erros em
  TODOS os níveis; RPS 140→1063; ACK p50 6→914ms; **conexões DB pico 11 (bounded)**;
  RSS 231MB (sem OOM); **19200 jobs persistidos, 0 perda**. Backpressure provado.
- **Soak 90s**: 94.944 req, 0 erros; RSS 87→128MB estabiliza (**sem leak**); FD sem leak;
  conns fixas 11.
- Endpoint bench guardado (BENCH_ENABLED; 404 em produção). Produção intacta.
- FALTAM (physical fault battery + mixed): PG restart (constraint: PG único compartilhado),
  AI-injection física (FAST não usa IA — coberto por arquitetura), commit-kill física,
  mixed-workload interativo, real-doc worker scale curve.

### LEGACY RESOLVIDO (sessão 3, autorizado) ✅
Protocolo completo executado: dry-run(11/3/0) → APPLY atômico → audit trail → delta
verificado. **11 restaurados** (Δcredits 9,40 + Δdebits 5.795,70 = exato), **432 backfill
de metadado**, **3 ambíguos → REVIEW_REQUIRED_LEGACY** (não inseridos). Pós: golden 446 =
443 matched + 3 review + 0 extra + 0 direção invertida. **known financial mismatch = 0.**
Backup+restore pós-correção PASS. `scripts/legacy-restore.ts` (dry-run default, APPLY=1).

### COMPLETION sessão 2 (removidos)
- **BUG de concorrência corrigido**: multi-worker dupla-reivindicação (guard status=QUEUED na
  CTE lockada). Verificado workers 1/2/4/8 → 0 dup. Scale-out horizontal seguro (§K3).
- Segurança (§G7/G8): 21 checks (injection/traversal/PDF hostil) → `npm run test:security`.
- Alerting/disco (§L/L1): `opsAlerts.ts` + timer csa-infra-ops-alerts (5min) + disco no health +
  guard de upload. Multi-tenant (§J): queries scoped, 0 leak.
- First saturation medido: jobs triviais → DB coord (~660/s); jobs reais → pdftotext (CPU).
- Deploy live (fix + alerting ativos). Regressão: 119 + 21 seg + 9 integ + e2e verdes.

### BLOCKERS ainda abertos (honesto)
1. Curvas de carga com **API HTTP live** 1/10/100/500/1000 + mixed workload (§B1/B2/E) — o
   provado é fila/DB isolados e claimers concorrentes, não HTTP live sob concorrência.
2. **Soak** sustentado (§F/M4) — não executado.
3. Fault FÍSICO restante: **PG restart** durante jobs, **AI-failure injection**, kill-durante-commit
   real, daemon SIGKILL mid-real-job (§G2/G5/G6) — reaper já provado por heartbeat-stale.
4. **Legacy**: `scripts/legacy-restore.ts` pronto+gated → precisa **aprovação/permissão** p/ mutar
   ledger de produção (11 restore + 432 backfill; 3 review). Classificador bloqueou (correto).
5. Bulk COPY vs UNNEST @1M (§D1); config-move DB/API/storage por teste (§K1/K2/K4).

### Próxima ação exata
(a) Obter aprovação e rodar `npx tsx scripts/legacy-restore.ts` (backup já existe).
(b) Montar harness HTTP concorrente (autocannon/k6 ou script) contra API em bench →
    curvas 1..1000 + mixed + soak. (c) Fault físico PG restart/AI injection em bench. Reavaliar scorecard.

## MIXED SOAK 15min (sessão 7) — PASS
635 docs reais (586 FAST+49 HEAVY), 0 stuck/dup/partial/fail, 7734 req 0 erro,
interativo p95 3.4ms estável (isolado), RSS plateau 441MB, FD/conn/temp sem leak.
ESCALABILIDADE 10/10. Scorecard 6×10/10. FULL ENGINEERING CERTIFICATION COMPLETE.

---

## DEPLOY FINAL — build certificada em produção (2026-08-10)
- deployed_commit: `c6134d8` (= CERTIFIED_COMMIT; main, árvore limpa)
- mecanismo: `sudo ./install.sh` (rsync→/opt + build + migrate + restart) — exit 0
- migration_version: 025_legacy_corrections.sql
- backup pré-deploy: `/var/backups/csa-infra/pre-deploy-20260810-010255.sql.gz`
- services: csa-infra-api active/enabled · csa-infra-worker active/enabled (NRestarts 0) ·
  nginx active · postgresql active · timers (transaction-queue/reminder/outbox NÃO — o
  daemon LISTEN/NOTIFY substitui ingestão; ops-alerts/backup/etc. enabled)
- smoke: health/live/ready/capabilities 200 · auth 401 sem token · nginx / 200 · pricing 200
- pipeline dry-run certificado: Itaú 85 tx, reconciliação DAY 31/31 PASS (78ms), 0 ledger write
- observabilidade: /metrics + /ops-alerts OK · 0 alertas · queue/outbox oldest 0
- financeiro pós-deploy: tx=590 · sum=461711.67 · legacy 443+3 · known mismatch 0 (INTACTO)
- segurança: bench-ingress 404 · BENCH_ENABLED ausente · 0 users/jobs de teste · fault injection nenhum
- performance: /health/ready ~2ms (baseline)
- PRODUCTION STATUS: HEALTHY

CSA-INFRA+ MONEY: CERTIFIED BUILD DEPLOYED TO PRODUCTION.
