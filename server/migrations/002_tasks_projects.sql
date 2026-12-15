-- Módulo Tarefas e Projetos.
-- Segue o padrão de transactions/commitments: tudo escopado por user_id, sem
-- RLS (o backend filtra pelo user_id do JWT) e sem conceito de workspace.

BEGIN;

CREATE EXTENSION IF NOT EXISTS unaccent;

-- Busca por título vinda do WhatsApp: "conclui reuniao" tem de achar "Reunião".
-- unaccent() é STABLE (depende do dicionário), então empacotamos numa função
-- IMMUTABLE para poder usar em índice se algum dia precisar.
CREATE OR REPLACE FUNCTION public.unaccent_lower(text)
RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT lower(public.unaccent('public.unaccent', $1)) $$;

-- ---------- Projetos ----------
CREATE TABLE IF NOT EXISTS public.projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_projects_user ON public.projects (user_id, created_at DESC);

DO $$ BEGIN
  ALTER TABLE public.projects
    ADD CONSTRAINT projects_status_check CHECK (status IN ('active', 'archived'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- Tarefas ----------
CREATE TABLE IF NOT EXISTS public.tasks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  -- SET NULL: apagar o projeto não deve levar as tarefas junto.
  project_id  uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  title       text NOT NULL,
  description text,
  status      text NOT NULL DEFAULT 'pending',
  due_at      timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tasks_user        ON public.tasks (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_user_status ON public.tasks (user_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_due         ON public.tasks (due_at) WHERE due_at IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE public.tasks
    ADD CONSTRAINT tasks_status_check CHECK (status IN ('pending', 'doing', 'done'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- Lembretes de tarefa ----------
-- reminder_queue nasceu para commitments e tem FK de commitment_id. Uma tarefa
-- não é um commitment, então ganha coluna própria — assim o worker existente
-- despacha os dois sem saber a diferença.
ALTER TABLE public.reminder_queue
  ADD COLUMN IF NOT EXISTS task_id uuid REFERENCES public.tasks(id) ON DELETE CASCADE;

COMMIT;
