-- Fase 2 (correção de integridade): documento que é EVIDÊNCIA de lançamento não pode
-- ser apagado por clique comum, nem o vínculo virar NULL. ADITIVA e REVERSÍVEL.
--
--   documents.deleted_at/deleted_by/deleted_reason  → SOFT DELETE (arquivamento). O
--     documento some da lista comum mas permanece no banco/disco, com vínculo e trilha.
--   FK transactions.document_id: de ON DELETE SET NULL → ON DELETE RESTRICT. O banco
--     passa a IMPEDIR a exclusão física de um documento ainda vinculado a transação —
--     a proveniência nunca é anulada silenciosamente.
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS deleted_at     timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by     text,
  ADD COLUMN IF NOT EXISTS deleted_reason text;

-- Troca a regra da FK: SET NULL → RESTRICT (o vínculo é sagrado enquanto o doc existir).
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS fk_tx_document;
ALTER TABLE public.transactions
  ADD CONSTRAINT fk_tx_document FOREIGN KEY (document_id)
  REFERENCES public.documents(id) ON DELETE RESTRICT;

-- Auditoria de arquivamento/exclusão de documento (quem, quando, por quê).
CREATE TABLE IF NOT EXISTS public.document_audit (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  action      text NOT NULL,            -- 'archive' | 'restore' | 'purge'
  reason      text,
  actor       text NOT NULL DEFAULT 'user',   -- 'user' | 'admin' | 'system'
  linked_tx   integer NOT NULL DEFAULT 0,     -- nº de transações vinculadas no momento
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_doc_audit ON public.document_audit (document_id, created_at DESC);
