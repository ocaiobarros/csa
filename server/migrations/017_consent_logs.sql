-- Trilha de auditoria do consentimento de cookies (LGPD): registra CADA escolha
-- do usuário (aceitar/rejeitar/personalizar) com data, versão da política, IP e
-- user-agent, servindo como prova do consentimento livre, informado e granular.
BEGIN;

CREATE TABLE IF NOT EXISTS public.consent_logs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Usuário logado, se houver (opt-in também acontece antes do login). Ao excluir
  -- a conta, o vínculo é anulado (SET NULL) mas o registro anonimizado é mantido.
  user_id        uuid REFERENCES public.users(id) ON DELETE SET NULL,
  -- Id anônimo do navegador (localStorage) para correlacionar mudanças sem login.
  anon_id        text,
  policy_version integer NOT NULL,
  -- { "necessary": true, "analytics": bool, "marketing": bool }
  choices        jsonb NOT NULL,
  ip             text,
  user_agent     text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_consent_logs_user    ON public.consent_logs (user_id)    WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_consent_logs_anon    ON public.consent_logs (anon_id)    WHERE anon_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_consent_logs_created ON public.consent_logs (created_at DESC);

COMMIT;
