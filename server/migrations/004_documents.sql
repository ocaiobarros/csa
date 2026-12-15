-- Módulo Documentos: arquivos do usuário (comprovantes, boletos, contratos).
-- Os bytes ficam no disco (WHATSAPP/DOCUMENTS_DIR), não no banco; aqui mora só
-- o metadado + o caminho relativo.

BEGIN;

CREATE TABLE IF NOT EXISTS public.documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  filename     text NOT NULL,
  mime         text NOT NULL,
  size         bigint NOT NULL,
  -- Relativo à raiz de documentos (ex.: "<user_id>/<uuid>.pdf"). Relativo, e
  -- não absoluto, para o diretório poder mudar sem reescrever o banco.
  storage_path text NOT NULL,
  source       text NOT NULL DEFAULT 'app',
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_documents_user ON public.documents (user_id, created_at DESC);

DO $$ BEGIN
  ALTER TABLE public.documents ADD CONSTRAINT documents_size_check CHECK (size > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.documents
    ADD CONSTRAINT documents_source_check CHECK (source IN ('app', 'whatsapp'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
