# WAVE 2 — Baseline factual do runtime (2026-08-09)

Inventário ANTES de qualquer refatoração de arquitetura (§1) + medições (§2).
Regra: reutilizar o que existe; introduzir o mínimo de componentes.

## Stack real
| Camada | Implementação |
|---|---|
| API framework | Fastify 5 (Node ≥20, TypeScript compilado p/ `dist/`) |
| Process model | **1 processo** `csa-infra-api.service` (systemd), `node dist/index.js`, bind `127.0.0.1:8080` |
| Reverse proxy | nginx → 127.0.0.1:8080 |
| Banco | PostgreSQL **17.10** (Debian) |
| Query layer | `pg` (sem ORM). Pool único `max: 10`, `idleTimeoutMillis: 30_000` (`src/db.ts`) |
| Fila | **Postgres** (`transaction_queue`, `payment_orders`) — sem Redis/Bull/AMQP |
| Workers | **NÃO são processos separados**: systemd `.timer` → `.service` (oneshot) → `POST /api/internal/*` (CRON_SECRET) → drena fila no MESMO processo da API |
| Storage docs | disco local `/var/lib/csa-infra/documents/<userId>/<uuid>.<ext>` (`lib/storage.ts`) |
| AI | Gemini (vision/STT) + chat/completions, via `src/ai/` — chamada de rede, segundos |
| Métricas | **nenhuma** (só logs `pino` + `system_logs`) |
| pg_stat_statements | **não instalado** (§18: não forçar em prod sem avaliar) |

## Modelo de fila existente (template p/ import_jobs)
`transaction_queue`: `id, idempotency_key UNIQUE, payload jsonb, status, attempts,
max_attempts, next_attempt_at, locked_at, processed_at, last_error, created_at`.
Worker `processTransactionQueue` (BATCH=25): libera locks órfãos (>5min), lock
otimista (`UPDATE … WHERE status='pending'`), backoff `[1,2,5,15,60]min`, dead após
max_attempts. Já tem idempotência (idempotency_key) e retry — **reaproveitar o padrão**.

## Caminho de ingestão ATUAL (o gap da WAVE 2)
`handleIncomingMedia` (WhatsApp) → valida → salva doc + INSERT documents → e então:
- **PDF**: `void (async () => runExtraction(...))()` — roda **DENTRO do processo da API**
  (extração text-first + parse + reconcile + gate + INSERT em transactions), desacoplado
  só por `void`. **Morre no restart, sem persistência de job, sem backpressure.** ← §3/§6.
- **imagem**: `runExtraction` inline (Vision) na request.
`registerStatementItems` grava em `transactions` com **1 INSERT bulk (UNNEST)** — já é bulk (§21 ok).
Idempotência documental por `content_sha256` (documents) + `idempotency_key` por linha.

## Medições baseline (§2)
| Métrica | Valor |
|---|---|
| `/health` (200) | ~10ms 1ª / <1ms quente — **roda query** (pricing) → §43 separar live/ready |
| API RSS | ~110 MB |
| API file descriptors | 23 |
| Conexões Postgres (total) | **2** (1 active + 1 idle) — pool max 10, folga enorme |
| Pipeline text-first Bradesco (15 pág) | extração 78ms · parse 8ms · **~86ms** |
| Pipeline text-first Itaú (4 pág) | extração 73ms · parse 3ms · **~76ms** |
| Pipeline text-first PicPay (5 pág) | extração 66ms · parse 3ms · **~69ms** |
| Vision (imagem CAIXA) | rede/AI — **segundos** (heavy) |
| Documents em disco | 23 MB / 15 arquivos |

**Leitura:** o caminho textual é barato e determinístico (~70–90ms, CPU/RAM baixos) →
**FAST worker**. O caminho Vision é caro (segundos, rede) → **HEAVY worker**. A separação
FAST/HEAVY se mapeia exatamente em text-first vs vision.

## Connection budget (§16)
Hoje: 1 API × pool 10 = **≤10 conexões**. Workers rodam no MESMO processo (não somam
pools). Uso real observado: 2. **Sem pressão** — não instalar PgBouncer (sem evidência).
Ao separar workers em processo próprio no futuro: orçar `API×10 + workerProc×N`.

## Decisões de arquitetura (inspecionadas, não perguntadas)
1. **Fila = PostgreSQL** com `SELECT … FOR UPDATE SKIP LOCKED` (reusa o padrão já
   existente; zero componente novo; persistente; backpressure por BATCH; fairness por
   filtro de claim). Redis seria componente extra sem ganho em 1 VM / baixo volume.
2. **import_jobs** = nova tabela modelada no `transaction_queue`, com state machine
   explícita e transições validadas.
3. **Worker** = novo endpoint interno `POST /api/internal/process-import-queue` + systemd
   timer, no mesmo padrão dos demais (separável em processo próprio depois, sem tocar domínio).
4. **Storage abstraction** = interface `DocumentStorage` com impl `LocalDocumentStorage`
   (hoje) — fronteira p/ S3 futuro sem reescrever domínio.
5. **Outbox** = tabela `outbox_events` gravada na MESMA transação do commit financeiro;
   publisher (worker) despacha WhatsApp com dedup por event id.
6. **Métricas** = registry in-process (counters + histogramas p50/p95/p99) exposto em
   `/api/internal/metrics` (baixa cardinalidade). Sem Prometheus server novo agora.

## Invariantes WAVE 1 (gate antes de mexer)
`cd server && npm test` → 89 PASS · typecheck · build. CAIXA 446/446. Rodado: **PASS**.
