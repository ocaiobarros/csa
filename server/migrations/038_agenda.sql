-- Fase B (paridade MF-010/MF-014) — AGENDA/COMPROMISSOS + lembretes. Preserva o domínio
-- existente (commitments + reminder_queue). ADITIVA e REVERSÍVEL.
--   profiles.timezone      timezone POR USUÁRIO (não assume UTC/servidor). IANA (ex.: America/Sao_Paulo).
--   commitments.person_id/task_id/charge_id/recurring_id  vínculos OPCIONAIS. ON DELETE SET NULL.
--   reminder_queue.commitment_id já existe; garante índice p/ idempotência de disparo.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'America/Sao_Paulo';

ALTER TABLE public.commitments
  ADD COLUMN IF NOT EXISTS person_id    uuid,
  ADD COLUMN IF NOT EXISTS task_id      uuid,
  ADD COLUMN IF NOT EXISTS charge_id    uuid,
  ADD COLUMN IF NOT EXISTS recurring_id uuid;

DO $$ BEGIN
  ALTER TABLE public.commitments ADD CONSTRAINT fk_commit_person FOREIGN KEY (person_id) REFERENCES public.people(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.commitments ADD CONSTRAINT fk_commit_task FOREIGN KEY (task_id) REFERENCES public.tasks(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.commitments ADD CONSTRAINT fk_commit_charge FOREIGN KEY (charge_id) REFERENCES public.charges(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.commitments ADD CONSTRAINT fk_commit_recurring FOREIGN KEY (recurring_id) REFERENCES public.recurring_transactions(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_commitments_user_due ON public.commitments (user_id, due_at);

-- Idempotência de disparo: no máximo 1 lembrete PENDENTE por (commitment, kind).
CREATE UNIQUE INDEX IF NOT EXISTS uq_reminder_commit_kind
  ON public.reminder_queue (commitment_id, reminder_kind) WHERE commitment_id IS NOT NULL AND status='pending';
