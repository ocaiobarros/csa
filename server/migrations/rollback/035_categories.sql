-- ROLLBACK da 035. Manual.
DROP INDEX IF EXISTS public.uq_category_user_name;
ALTER TABLE public.categories DROP COLUMN IF EXISTS is_default;
