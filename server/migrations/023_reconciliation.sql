-- Reconciliação por saldo (camada de VALIDAÇÃO — não muda direção):
--   balance_after         = saldo do documento após o lançamento (auditoria)
--   reconciliation_status = PASS | CONFLICT | NOT_AVAILABLE (por lançamento)
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS balance_after numeric(14,2),
  ADD COLUMN IF NOT EXISTS reconciliation_status text;
