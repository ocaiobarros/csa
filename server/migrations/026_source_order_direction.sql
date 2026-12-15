-- Hardening CAIXA (direção determinística). Aditivo e backward-safe.
--   source_sequence     = ordem do lançamento DENTRO do documento (0..N-1). Torna a
--                         cadeia de saldo reconstruível sem depender de occurred_at
--                         (várias linhas podem ter o mesmo horário).
--   source_direction_raw= direção literal crua da fonte (Vision/OCR), preservada para
--                         auditoria quando a direção canônica veio do saldo (conflito D/C).
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS source_sequence integer,
  ADD COLUMN IF NOT EXISTS source_direction_raw text;
