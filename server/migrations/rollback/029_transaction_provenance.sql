-- ROLLBACK da 029. Manual (fora da aplicação automática). Nenhum dado financeiro é tocado;
-- apagar transaction_audit descarta apenas o histórico de alterações, não as transações.
DROP TABLE IF EXISTS public.transaction_audit;
DROP INDEX IF EXISTS public.idx_tx_document;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS fk_tx_document;
ALTER TABLE public.transactions DROP COLUMN IF EXISTS document_id;
