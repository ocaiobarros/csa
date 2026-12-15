-- Rollback da 048.
DROP INDEX IF EXISTS public.idx_reminder_queue_task_id;
DROP INDEX IF EXISTS public.idx_reminder_queue_charge_id;
DROP INDEX IF EXISTS public.idx_reminder_queue_invoice_id;
DROP INDEX IF EXISTS public.idx_reminder_queue_commitment_id;
DROP INDEX IF EXISTS public.idx_transactions_recurring;
