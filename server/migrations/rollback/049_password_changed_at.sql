-- Rollback da 049.
ALTER TABLE public.users DROP COLUMN IF EXISTS password_changed_at;
