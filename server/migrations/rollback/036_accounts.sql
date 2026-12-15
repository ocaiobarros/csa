-- ROLLBACK da 036. Manual.
DROP TABLE IF EXISTS public.account_audit;
DROP INDEX IF EXISTS public.idx_tx_account;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS fk_tx_account;
ALTER TABLE public.transactions DROP COLUMN IF EXISTS account_id;
DROP TABLE IF EXISTS public.accounts;
