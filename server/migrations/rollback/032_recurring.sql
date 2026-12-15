-- ROLLBACK da 032. Manual. Remove só as colunas/índice aditivos.
DROP INDEX IF EXISTS public.idx_recurring_due;
ALTER TABLE public.recurring_transactions
  DROP COLUMN IF EXISTS category,
  DROP COLUMN IF EXISTS last_generated_at,
  DROP COLUMN IF EXISTS last_generated_ym;
