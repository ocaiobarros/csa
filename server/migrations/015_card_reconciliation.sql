-- Conciliação do cartão com o app do banco, SEM obrigar o usuário a classificar
-- cada compra como "pendente" ou "já na fatura".
--
-- O usuário informa um número do banco: o "limite utilizado" (bank_used_limit).
-- O sistema calcula automaticamente a diferença pro que está cadastrado:
--   compras_pendentes = bank_used_limit - comprometido_cadastrado
-- Essa diferença compõe o total utilizado e o disponível, mas NÃO entra na
-- próxima fatura. bank_used_at guarda quando foi a última conciliação.

BEGIN;

ALTER TABLE public.credit_cards
  ADD COLUMN IF NOT EXISTS bank_used_limit numeric(14,2),
  ADD COLUMN IF NOT EXISTS bank_used_at    timestamptz;

COMMIT;
