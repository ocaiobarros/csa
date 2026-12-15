-- ROLLBACK da 034. Manual.
DROP INDEX IF EXISTS public.idx_charges_person;
ALTER TABLE public.charges DROP CONSTRAINT IF EXISTS fk_charge_person;
ALTER TABLE public.charges DROP COLUMN IF EXISTS person_id;
DROP TABLE IF EXISTS public.people;
