-- Rollback da 047.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='profiles_subscription_status_chk') THEN
    ALTER TABLE public.profiles DROP CONSTRAINT profiles_subscription_status_chk;
  END IF;
END $$;
