-- ROLLBACK da 030. Manual. Volta a FK para SET NULL e remove as colunas/tabela aditivas.
DROP TABLE IF EXISTS public.document_audit;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS fk_tx_document;
ALTER TABLE public.transactions
  ADD CONSTRAINT fk_tx_document FOREIGN KEY (document_id)
  REFERENCES public.documents(id) ON DELETE SET NULL;
ALTER TABLE public.documents
  DROP COLUMN IF EXISTS deleted_at,
  DROP COLUMN IF EXISTS deleted_by,
  DROP COLUMN IF EXISTS deleted_reason;
