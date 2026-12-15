-- Fase 1 (categorização) — colunas ADITIVAS para classificação auditável.
-- ESTRITAMENTE ADITIVA e REVERSÍVEL (rollback em 027_categorization_rollback.sql):
--   • NÃO altera value/amount, type/direção, occurred_at/data-hora original, saldo,
--     documento, idempotency_key nem qualquer identificador da transação.
--   • Todas as colunas nascem NULL nas linhas existentes (nenhum dado é preenchido
--     aqui — o backfill é um passo separado, precedido de dry-run e checkpoint).
--
--   normalized_description  descrição normalizada p/ matching (original preservada em description).
--   category_confidence     0..1 (nível de confiança da classificação automática).
--   category_source         quem classificou: auto_rule | user_rule | manual | legacy_import.
--   category_status         estado: legacy | auto | needs_review | confirmed.
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS normalized_description text,
  ADD COLUMN IF NOT EXISTS category_confidence    numeric(4,3),
  ADD COLUMN IF NOT EXISTS category_source        text,
  ADD COLUMN IF NOT EXISTS category_status        text;

DO $$ BEGIN
  ALTER TABLE public.transactions ADD CONSTRAINT chk_category_source
    CHECK (category_source IS NULL OR category_source IN ('auto_rule','user_rule','manual','legacy_import'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.transactions ADD CONSTRAINT chk_category_status
    CHECK (category_status IS NULL OR category_status IN ('legacy','auto','needs_review','confirmed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.transactions ADD CONSTRAINT chk_category_confidence
    CHECK (category_confidence IS NULL OR (category_confidence >= 0 AND category_confidence <= 1));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Índice p/ a fila de revisão (linhas que precisam de olhos humanos).
CREATE INDEX IF NOT EXISTS idx_tx_needs_review
  ON public.transactions (user_id) WHERE category_status = 'needs_review';
