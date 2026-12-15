-- ROLLBACK da 028 (movement_class). Manual (fora da aplicação automática do migrate.js).
-- Remove SOMENTE a coluna/constraint/índice aditivos; nenhum dado financeiro é tocado.
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS chk_movement_class;
DROP INDEX IF EXISTS public.idx_tx_movement_class;
ALTER TABLE public.transactions DROP COLUMN IF EXISTS movement_class;
