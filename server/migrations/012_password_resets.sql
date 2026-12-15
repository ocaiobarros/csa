-- Recuperação de senha por código enviado no WhatsApp (o produto não tem SMTP;
-- o canal é o WhatsApp que o usuário já usa). Guarda o código como HASH (nunca
-- em claro), com validade curta e uso único.

BEGIN;

CREATE TABLE IF NOT EXISTS public.password_resets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  attempts   int  NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON public.password_resets (user_id, created_at DESC);

COMMIT;
