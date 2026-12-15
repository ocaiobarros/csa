-- ROLLBACK da 038. Manual.
DROP INDEX IF EXISTS public.uq_reminder_commit_kind;
DROP INDEX IF EXISTS public.idx_commitments_user_due;
ALTER TABLE public.commitments DROP CONSTRAINT IF EXISTS fk_commit_person;
ALTER TABLE public.commitments DROP CONSTRAINT IF EXISTS fk_commit_task;
ALTER TABLE public.commitments DROP CONSTRAINT IF EXISTS fk_commit_charge;
ALTER TABLE public.commitments DROP CONSTRAINT IF EXISTS fk_commit_recurring;
ALTER TABLE public.commitments
  DROP COLUMN IF EXISTS person_id, DROP COLUMN IF EXISTS task_id,
  DROP COLUMN IF EXISTS charge_id, DROP COLUMN IF EXISTS recurring_id;
ALTER TABLE public.profiles DROP COLUMN IF EXISTS timezone;
