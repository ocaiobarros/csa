-- WAVE 2 — Runtime assíncrono. Aditivo e backward-safe (não altera dados existentes).
--
-- import_jobs: estado PERSISTENTE do processamento de um documento (sobrevive a
-- restart de API/worker). Fila via Postgres (SELECT … FOR UPDATE SKIP LOCKED).
-- outbox_events: evento gravado na MESMA transação do efeito financeiro; publisher
-- despacha depois com dedup (garante que commit + notificação são atômicos).

CREATE TABLE IF NOT EXISTS public.import_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,            -- = user_id (isolamento multi-tenant)
  document_id     uuid,                     -- documents.id (preenchido em STORED)
  content_sha256  text NOT NULL,            -- idempotência documental
  filename        text NOT NULL,
  mime            text NOT NULL,
  source          text NOT NULL DEFAULT 'whatsapp',
  reply_phone     text,                     -- destino da notificação terminal (outbox)
  wants_delete    boolean NOT NULL DEFAULT false,

  status          text NOT NULL DEFAULT 'RECEIVED',
  queue_class     text NOT NULL DEFAULT 'FAST',   -- FAST (textual/determinístico) | HEAVY (imagem/Vision)

  layout_id       text,
  parser_version  text,

  attempt         integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at       timestamptz,
  locked_by       text,
  heartbeat_at    timestamptz,

  created_at      timestamptz NOT NULL DEFAULT now(),
  queued_at       timestamptz,
  started_at      timestamptz,
  finished_at     timestamptz,

  rows_detected   integer,
  rows_valid      integer,
  rows_written    integer,

  error_code      text,
  error_detail    text,
  correlation_id  text,

  -- Idempotência do JOB: o MESMO documento (por conteúdo) do MESMO tenant não gera
  -- dois jobs. Reenvio → ON CONFLICT DO NOTHING no enqueue.
  CONSTRAINT uq_import_jobs_tenant_sha UNIQUE (tenant_id, content_sha256)
);

-- Claim do worker filtra por (queue_class, status, next_attempt_at).
CREATE INDEX IF NOT EXISTS idx_import_jobs_claim
  ON public.import_jobs (queue_class, status, next_attempt_at);
-- Watchdog varre por status + heartbeat.
CREATE INDEX IF NOT EXISTS idx_import_jobs_status
  ON public.import_jobs (status, heartbeat_at);

CREATE TABLE IF NOT EXISTS public.outbox_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type  text NOT NULL,            -- 'import_job'
  aggregate_id    uuid NOT NULL,
  tenant_id       uuid NOT NULL,
  event_type      text NOT NULL,            -- 'notification'
  payload         jsonb NOT NULL,
  dedup_key       text UNIQUE,              -- idempotência do publisher
  status          text NOT NULL DEFAULT 'pending',  -- pending | published | dead
  attempts        integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 8,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  last_error      text
);
CREATE INDEX IF NOT EXISTS idx_outbox_due
  ON public.outbox_events (status, next_attempt_at);
