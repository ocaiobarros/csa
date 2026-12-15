-- Fase 2 (rastreabilidade) — vínculo EXPLÍCITO transação↔documento + histórico de
-- alterações. ADITIVA e REVERSÍVEL (rollback em rollback/029_transaction_provenance.sql).
-- NÃO altera amount/type/direção/data/saldo/id nem qualquer campo financeiro.
--
--   transactions.document_id  FK opcional p/ o documento de origem (extrato/nota/comprovante).
--                             ON DELETE SET NULL: apagar o documento NÃO apaga a transação,
--                             só desfaz o vínculo (a transação permanece no ledger).
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS document_id uuid;

DO $$ BEGIN
  ALTER TABLE public.transactions
    ADD CONSTRAINT fk_tx_document FOREIGN KEY (document_id)
    REFERENCES public.documents(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_tx_document ON public.transactions (document_id) WHERE document_id IS NOT NULL;

-- Histórico de alterações manuais da transação (categoria, classe, etc.). Imutável:
-- cada mudança é um INSERT. Base para a UI de revisão e para "regra aprendida" (Fase 3).
CREATE TABLE IF NOT EXISTS public.transaction_audit (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id uuid NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL,
  field        text NOT NULL,            -- 'category' | 'movement_class' | 'category_status' | ...
  old_value    text,
  new_value    text,
  changed_by   text NOT NULL DEFAULT 'user',  -- 'user' | 'rule' | 'system'
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tx_audit_tx ON public.transaction_audit (transaction_id, created_at DESC);
