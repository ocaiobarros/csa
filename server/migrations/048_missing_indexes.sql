-- TM-032: FKs usadas por CASCADE sem índice próprio → seq scan ao excluir
-- task/charge/invoice/commitment e ao filtrar. Cria índices parciais. Guardado
-- por existência de coluna (não falha se o schema divergir). Idempotente.
DO $$
DECLARE
  c record;
  cols text[] := ARRAY['task_id','charge_id','invoice_id','commitment_id'];
  col text;
BEGIN
  FOREACH col IN ARRAY cols LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='reminder_queue' AND column_name=col) THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.reminder_queue(%I) WHERE %I IS NOT NULL',
        'idx_reminder_queue_' || col, col, col);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema='public' AND table_name='transactions' AND column_name='recurring_id') THEN
    CREATE INDEX IF NOT EXISTS idx_transactions_recurring
      ON public.transactions(recurring_id) WHERE recurring_id IS NOT NULL;
  END IF;
END $$;
