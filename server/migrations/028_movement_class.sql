-- Fase 1 (correção semântica): classe de MOVIMENTO, distinta do `type` contábil.
-- ADITIVA e REVERSÍVEL (rollback em rollback/028_movement_class.sql). NÃO altera type,
-- amount, direção, data/hora, saldo, documento nem id.
--
--   type (income/expense)  = direção CONTÁBIL — afeta o saldo da conta (INALTERADO).
--   movement_class         = semântica p/ ANÁLISE de consumo:
--       expense       gasto real (entra em categoria/orçamento/consumo);
--       income        receita real;
--       transfer      movimentação entre contas PRÓPRIAS — NÃO infla consumo/entrada/saída
--                     de análise; aparece como movimentação patrimonial separada;
--       needs_review  PIX de pessoa física sem contexto — pendente de decisão humana;
--       legacy        ainda não classificado.
-- O SALDO continua = opening + Σincome − Σexpense por `type` (transfer conta no caixa
-- da conta, mas é EXCLUÍDO das métricas de consumo pelas queries de análise).
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS movement_class text;

DO $$ BEGIN
  ALTER TABLE public.transactions ADD CONSTRAINT chk_movement_class
    CHECK (movement_class IS NULL OR movement_class IN ('expense','income','transfer','needs_review','legacy'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Índices p/ as análises separarem consumo de transferência/pendência.
CREATE INDEX IF NOT EXISTS idx_tx_movement_class ON public.transactions (user_id, movement_class);
