-- Rollback da 046: remove as FKs de ownership adicionadas (mantém os índices,
-- que são inofensivos). Idempotente.
DO $$
DECLARE
  t text;
  tbls text[] := ARRAY[
    'legacy_corrections','document_audit','category_rules','people',
    'accounts','account_audit','notes','note_audit'
  ];
BEGIN
  FOREACH t IN ARRAY tbls LOOP
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_user_id_fkey') THEN
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', t, t || '_user_id_fkey');
    END IF;
  END LOOP;
END $$;
