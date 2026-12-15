-- CSA-Infra+ Money — schema base (self-hosted, PostgreSQL nativo)
-- Reconstrói fielmente o schema que antes vivia num banco em nuvem (incl. as
-- tabelas profiles/user_roles/has_role que nunca estavam versionadas).
--
-- Diferença de arquitetura vs. o banco anterior:
--  - A autenticação passa a ser NOSSA (tabela `users`), não o GoTrue.
--  - A autorização é feita na camada de aplicação (Node), por isso NÃO
--    dependemos de RLS: o backend conecta como um único papel e sempre
--    filtra por user_id do JWT. Mantemos os dados idênticos.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()

-- ---------- Enums ----------
DO $$ BEGIN
  CREATE TYPE public.transaction_type AS ENUM ('income', 'expense');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- Usuários (substitui a tabela de usuários do banco anterior) ----------
CREATE TABLE IF NOT EXISTS public.users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- e-mail único, case-insensitive
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key ON public.users (lower(email));

-- ---------- Perfis ----------
CREATE TABLE IF NOT EXISTS public.profiles (
  id                  uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  full_name           text,
  phone_number        text,
  avatar_url          text,
  subscription_status text NOT NULL DEFAULT 'trial',
  next_billing_date   date,
  mp_subscription_id  text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
-- telefone único quando presente (lookup do bot por telefone)
CREATE UNIQUE INDEX IF NOT EXISTS profiles_phone_number_key
  ON public.profiles (phone_number) WHERE phone_number IS NOT NULL;

-- ---------- Papéis (RBAC) ----------
CREATE TABLE IF NOT EXISTS public.user_roles (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role    public.app_role NOT NULL,
  UNIQUE (user_id, role)
);

-- has_role: mantido por paridade (usado em consultas/relatórios).
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role
  );
$$;

-- ---------- Categorias ----------
CREATE TABLE IF NOT EXISTS public.categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  type       text NOT NULL,                 -- 'income' | 'expense'
  color      text NOT NULL DEFAULT '#64748b',
  keywords   text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_categories_user ON public.categories(user_id);

-- ---------- Transações ----------
CREATE TABLE IF NOT EXISTS public.transactions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type             public.transaction_type NOT NULL,
  category         text NOT NULL,
  description      text,
  amount           numeric(12,2) NOT NULL CHECK (amount > 0),
  transaction_date date NOT NULL DEFAULT CURRENT_DATE,
  status           text NOT NULL DEFAULT 'realized',   -- 'realized' | 'planned'
  due_date         date,
  source           text NOT NULL DEFAULT 'app',        -- 'app' | 'whatsapp' | 'recurring'
  idempotency_key  text,
  recurring_id     uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_transactions_user_date
  ON public.transactions(user_id, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_user_status_due
  ON public.transactions(user_id, status, due_date);
CREATE UNIQUE INDEX IF NOT EXISTS transactions_idempotency_key_key
  ON public.transactions(idempotency_key) WHERE idempotency_key IS NOT NULL;

-- ---------- Compromissos ----------
CREATE TABLE IF NOT EXISTS public.commitments (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title                  text NOT NULL,
  description            text,
  commitment_type        text NOT NULL,                -- 'appointment' | 'task' | 'bill'
  due_at                 timestamptz NOT NULL,
  status                 text NOT NULL DEFAULT 'pending',
  source                 text NOT NULL DEFAULT 'app',
  reminder_30min_sent_at timestamptz,
  reminder_daily_sent_at timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commitments_user_due ON public.commitments(user_id, due_at);

-- ---------- Estado de conversa (bot) ----------
CREATE TABLE IF NOT EXISTS public.conversation_state (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  phone_number text NOT NULL,
  state        text NOT NULL,
  context      jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at   timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_conversation_state_phone ON public.conversation_state(phone_number);

-- ---------- Transações recorrentes ----------
CREATE TABLE IF NOT EXISTS public.recurring_transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type            text NOT NULL,
  amount          numeric(12,2) NOT NULL CHECK (amount > 0),
  category_id     uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  day_of_month    integer CHECK (day_of_month BETWEEN 1 AND 31),
  description     text,
  recurrence_rule text NOT NULL DEFAULT 'monthly',
  next_run_at     timestamptz NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recurring_next_run
  ON public.recurring_transactions(next_run_at) WHERE active;

-- ---------- Fila de lembretes ----------
CREATE TABLE IF NOT EXISTS public.reminder_queue (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  commitment_id   uuid REFERENCES public.commitments(id) ON DELETE CASCADE,
  channel         text NOT NULL DEFAULT 'whatsapp',
  reminder_kind   text NOT NULL,
  message         text NOT NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'pending',
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reminder_queue_due
  ON public.reminder_queue(status, next_attempt_at);

-- ---------- Fila de transações (WhatsApp → banco) ----------
CREATE TABLE IF NOT EXISTS public.transaction_queue (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending',
  attempts        integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at       timestamptz,
  processed_at    timestamptz,
  transaction_id  uuid,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_transaction_queue_due
  ON public.transaction_queue(status, next_attempt_at);

-- ---------- Ordens de pagamento (Mercado Pago) ----------
CREATE TABLE IF NOT EXISTS public.payment_orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  amount            numeric(12,2) NOT NULL CHECK (amount > 0),
  currency          text NOT NULL DEFAULT 'BRL',
  provider          text NOT NULL DEFAULT 'mercadopago',
  payment_method    text NOT NULL,
  status            text NOT NULL DEFAULT 'pending',
  idempotency_key   text NOT NULL UNIQUE,
  mp_payment_id     text,
  mp_preapproval_id text,
  qr_code           text,
  qr_code_base64    text,
  expires_at        timestamptz,
  approved_at       timestamptz,
  metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_orders_user   ON public.payment_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_mp_pay  ON public.payment_orders(mp_payment_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status  ON public.payment_orders(status, expires_at);

-- ---------- Histórico de assinatura ----------
CREATE TABLE IF NOT EXISTS public.subscription_history (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  payment_id text,
  amount     numeric(12,2),
  status     text NOT NULL,
  metadata   jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- idempotência de webhook: um payment_id só entra uma vez
CREATE UNIQUE INDEX IF NOT EXISTS subscription_history_payment_id_key
  ON public.subscription_history(payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_subscription_history_user ON public.subscription_history(user_id, created_at DESC);

-- ---------- Saúde do sistema (heartbeat) ----------
CREATE TABLE IF NOT EXISTS public.system_health (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_name text NOT NULL UNIQUE,
  last_ping    timestamptz NOT NULL DEFAULT now(),
  metadata     jsonb DEFAULT '{}'::jsonb
);

-- ---------- Logs estruturados ----------
CREATE TABLE IF NOT EXISTS public.system_logs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  level      text NOT NULL DEFAULT 'info',
  source     text NOT NULL,
  message    text NOT NULL,
  metadata   jsonb DEFAULT '{}'::jsonb,
  user_id    uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_system_logs_created ON public.system_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_logs_level   ON public.system_logs(level, created_at DESC);

-- ---------- Rate limit ----------
CREATE TABLE IF NOT EXISTS public.rate_limit_log (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier text NOT NULL,
  endpoint   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_lookup
  ON public.rate_limit_log(endpoint, identifier, created_at DESC);

-- ---------- Google Calendar (tabelas preservadas por fidelidade de schema) ----------
CREATE TABLE IF NOT EXISTS public.google_calendar_connections (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  google_email    text,
  active          boolean NOT NULL DEFAULT false,
  connected_at    timestamptz,
  disconnected_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.calendar_sync_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES public.google_calendar_connections(id) ON DELETE SET NULL,
  level         text NOT NULL,
  message       text,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- Rate limit atômico ----------
-- Conta eventos na janela; se abaixo do limite, registra e libera (true).
CREATE OR REPLACE FUNCTION public.check_and_log_rate_limit(
  _identifier text, _endpoint text, _max integer, _window_sec integer
) RETURNS boolean
LANGUAGE plpgsql
AS $$
DECLARE
  cnt integer;
BEGIN
  SELECT count(*) INTO cnt
  FROM public.rate_limit_log
  WHERE endpoint = _endpoint
    AND identifier = _identifier
    AND created_at > now() - make_interval(secs => _window_sec);

  IF cnt >= _max THEN
    RETURN false;
  END IF;

  INSERT INTO public.rate_limit_log (identifier, endpoint) VALUES (_identifier, _endpoint);
  RETURN true;
END;
$$;

-- ---------- Limpezas (chamadas pelos timers de manutenção) ----------
CREATE OR REPLACE FUNCTION public.cleanup_rate_limit_log() RETURNS void
LANGUAGE sql AS $$
  DELETE FROM public.rate_limit_log WHERE created_at < now() - interval '1 day';
$$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_conversation_states() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  WITH del AS (
    DELETE FROM public.conversation_state WHERE expires_at < now() RETURNING 1
  ) SELECT count(*) INTO n FROM del;
  RETURN n;
END;
$$;

-- ---------- Seed de categorias padrão ao criar um perfil ----------
CREATE OR REPLACE FUNCTION public.seed_default_categories() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.categories (user_id, name, type, color, keywords) VALUES
    (NEW.id, 'Alimentação', 'expense', '#f97316', ARRAY['mercado','ifood','restaurante','almoco','janta','lanche','padaria','comida']),
    (NEW.id, 'Transporte',  'expense', '#3b82f6', ARRAY['uber','99','gasolina','combustivel','onibus','taxi','metro']),
    (NEW.id, 'Moradia',     'expense', '#8b5cf6', ARRAY['aluguel','condominio','luz','agua','internet','energia']),
    (NEW.id, 'Saúde',       'expense', '#ef4444', ARRAY['farmacia','remedio','consulta','plano','academia','medico','dentista']),
    (NEW.id, 'Lazer',       'expense', '#ec4899', ARRAY['cinema','show','viagem','bar','balada','festa']),
    (NEW.id, 'Educação',    'expense', '#14b8a6', ARRAY['curso','faculdade','escola','livro']),
    (NEW.id, 'Outros',      'expense', '#64748b', ARRAY[]::text[]),
    (NEW.id, 'Salário',     'income',  '#22c55e', ARRAY['salario','holerite','pagamento']),
    (NEW.id, 'Freelance',   'income',  '#84cc16', ARRAY['freela','freelance','bico','servico']),
    (NEW.id, 'Outros',      'income',  '#64748b', ARRAY[]::text[])
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_seed_categories_after_profile ON public.profiles;
CREATE TRIGGER trg_seed_categories_after_profile
  AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.seed_default_categories();

-- ---------- Views de relatório ----------
-- OBS: as views abaixo foram RECONSTRUÍDAS. No banco anterior elas
-- foram criadas fora das migrations; a semântica aqui é a intuitiva e documentada.
CREATE OR REPLACE VIEW public.subscription_stats AS
SELECT
  count(*)                                                         AS total_users,
  count(*) FILTER (WHERE subscription_status = 'trial')            AS trial_count,
  count(*) FILTER (WHERE subscription_status = 'active')           AS active_count,
  count(*) FILTER (WHERE subscription_status = 'past_due')         AS past_due_count,
  count(*) FILTER (WHERE subscription_status = 'paused')           AS paused_count,
  count(*) FILTER (WHERE subscription_status = 'canceled')         AS canceled_count,
  count(*) FILTER (WHERE subscription_status = 'inactive')         AS inactive_count
FROM public.profiles;

CREATE OR REPLACE VIEW public.churn_stats AS
SELECT
  (SELECT count(DISTINCT user_id) FROM public.subscription_history
     WHERE status = 'canceled' AND created_at > now() - interval '30 days') AS churned_30d,
  (SELECT count(DISTINCT user_id) FROM public.subscription_history
     WHERE status = 'past_due' AND created_at > now() - interval '30 days') AS past_due_30d;

COMMIT;
