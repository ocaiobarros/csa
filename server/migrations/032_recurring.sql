-- Fase B (paridade) — RECORRÊNCIAS (contas fixas). A tabela recurring_transactions já
-- existia mas o ciclo estava QUEBRADO: registrada via WhatsApp e nunca gerava lançamento.
-- Colunas aditivas p/ fechar o ciclo (geração idempotente) e casar com o modelo de
-- categoria por TEXTO do resto do app. ADITIVA e REVERSÍVEL.
--   category            texto (como transactions.category); category_id (uuid órfão) fica ignorado.
--   last_generated_at   quando a última ocorrência foi gerada (auditoria/idempotência).
--   last_generated_ym   'YYYY-MM' da última geração — trava dupla geração no mesmo mês.
ALTER TABLE public.recurring_transactions
  ADD COLUMN IF NOT EXISTS category          text,
  ADD COLUMN IF NOT EXISTS last_generated_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_generated_ym text;

CREATE INDEX IF NOT EXISTS idx_recurring_due
  ON public.recurring_transactions (next_run_at) WHERE active;

-- marca de origem no ledger p/ rastrear lançamentos gerados por recorrência.
-- (transactions.source é texto livre; nenhuma constraint a alterar.)
