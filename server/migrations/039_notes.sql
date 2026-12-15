-- Fase B (paridade MF-011b) — NOTAS. Privadas por usuário; vínculo OPCIONAL ao arquivo
-- financeiro EXISTENTE (documents) — não duplica arquivo. Arquivamento + auditoria.
-- ADITIVA e REVERSÍVEL. Nenhuma nota é pública (sempre escopada a user_id).
CREATE TABLE IF NOT EXISTS public.notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  title       text NOT NULL DEFAULT '',
  content     text NOT NULL DEFAULT '',        -- texto plano (o app NUNCA renderiza como HTML)
  document_id uuid,                             -- vínculo ao arquivo existente (não duplica)
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notes_user ON public.notes (user_id, updated_at DESC) WHERE archived_at IS NULL;
-- índice de busca full-text simples (title + content) — busca server-side.
CREATE INDEX IF NOT EXISTS idx_notes_search ON public.notes USING gin (to_tsvector('portuguese', title || ' ' || content));

DO $$ BEGIN
  ALTER TABLE public.notes ADD CONSTRAINT fk_note_document FOREIGN KEY (document_id)
    REFERENCES public.documents(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.note_audit (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note_id    uuid NOT NULL,
  user_id    uuid NOT NULL,
  action     text NOT NULL,                     -- 'create' | 'update' | 'archive' | 'restore'
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_note_audit ON public.note_audit (note_id, created_at DESC);
