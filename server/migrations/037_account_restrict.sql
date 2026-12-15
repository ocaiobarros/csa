-- Fase B (correção preventiva) — conta com lançamentos vinculados NÃO pode sofrer
-- exclusão física: a transação histórica nunca perde sua conta de origem. Troca a FK
-- transactions.account_id de ON DELETE SET NULL → ON DELETE RESTRICT. Arquivamento
-- (accounts.archived_at) continua sendo o fluxo normal. ADITIVA e REVERSÍVEL.
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS fk_tx_account;
ALTER TABLE public.transactions
  ADD CONSTRAINT fk_tx_account FOREIGN KEY (account_id)
  REFERENCES public.accounts(id) ON DELETE RESTRICT;
