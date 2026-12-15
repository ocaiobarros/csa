-- Saldo inicial da conta: quanto o usuário já tinha ANTES do primeiro lançamento
-- registrado. O "saldo em conta" passa a ser opening_balance + (entradas - saídas),
-- para acompanhar o saldo bancário real de quem começou a registrar no meio.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS opening_balance numeric(14,2) NOT NULL DEFAULT 0;
