-- WAVE 3 — Trilha de auditoria de correções do ledger legacy (§I6). Aditiva.
-- Toda mudança em lançamento legacy fica registrada aqui (reversível/rastreável):
-- valor antigo, valor novo, documento-fonte, parser, motivo, timestamp.
CREATE TABLE IF NOT EXISTS public.legacy_corrections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL,
  transaction_id uuid,                 -- lançamento afetado (novo, no caso de restauração)
  action         text NOT NULL,        -- 'RESTORE_MISSING' | 'BACKFILL_METADATA' | 'REVIEW_REQUIRED_LEGACY'
  old_state      jsonb,
  new_state      jsonb,
  source         text NOT NULL,        -- ex.: 'caixa_golden_446'
  parser_version text,
  reason         text NOT NULL,        -- ex.: 'REPROCESS_CERTIFICATION'
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_legacy_corrections_user ON public.legacy_corrections(user_id, created_at);
