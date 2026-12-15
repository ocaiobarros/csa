-- ROLLBACK da 037. Volta a FK para ON DELETE SET NULL.
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS fk_tx_account;
ALTER TABLE public.transactions
  ADD CONSTRAINT fk_tx_account FOREIGN KEY (account_id)
  REFERENCES public.accounts(id) ON DELETE SET NULL;
