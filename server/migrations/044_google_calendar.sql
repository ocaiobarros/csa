-- Integração com o Google Agenda (push app → Google): compromissos, vencimentos de
-- contas e tarefas com prazo viram eventos no Google Calendar do usuário.
--
-- Tokens OAuth por usuário. Guardamos o refresh_token (longa duração) para renovar o
-- access_token quando expira. Um usuário = uma conta Google conectada.
CREATE TABLE IF NOT EXISTS public.google_integration (
  user_id        uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  refresh_token  text NOT NULL,
  access_token   text,
  token_expiry   timestamptz,
  calendar_email text,               -- e-mail da conta Google conectada (exibição)
  last_sync_at   timestamptz,
  connected_at   timestamptz NOT NULL DEFAULT now()
);

-- Mapa item-do-app → evento-do-Google, para ATUALIZAR/APAGAR o evento certo e pular
-- os que não mudaram (content_hash). kind ∈ commitment | charge | task.
CREATE TABLE IF NOT EXISTS public.google_synced_events (
  user_id         uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('commitment','charge','task')),
  ref_id          uuid NOT NULL,
  google_event_id text NOT NULL,
  content_hash    text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, ref_id)
);
