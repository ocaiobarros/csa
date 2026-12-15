-- Idempotência de importação na ORIGEM: guarda o SHA-256 do conteúdo do arquivo.
-- Reenviar o MESMO extrato (mesmo conteúdo) não reprocessa nem duplica lançamentos.
-- É a barreira determinística contra duplicação — independente da IA.
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS content_sha256 text;
CREATE INDEX IF NOT EXISTS idx_documents_user_hash
  ON public.documents(user_id, content_sha256) WHERE content_sha256 IS NOT NULL;
