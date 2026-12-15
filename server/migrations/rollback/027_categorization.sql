-- ROLLBACK da 027 (categorização). NÃO é aplicado pelo migrate.js (não tem prefixo
-- numérico de aplicação automática — é executado manualmente se preciso reverter).
-- Remove SOMENTE as colunas/constraints/índice aditivos; nenhum dado financeiro é tocado.
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS chk_category_source;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS chk_category_status;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS chk_category_confidence;
DROP INDEX IF EXISTS public.idx_tx_needs_review;
ALTER TABLE public.transactions
  DROP COLUMN IF EXISTS normalized_description,
  DROP COLUMN IF EXISTS category_confidence,
  DROP COLUMN IF EXISTS category_source,
  DROP COLUMN IF EXISTS category_status;
