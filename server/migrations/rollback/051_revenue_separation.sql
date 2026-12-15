-- Rollback da 051: restaura as views da era 007 e remove a coluna.
DROP VIEW IF EXISTS public.subscription_stats;
CREATE VIEW public.subscription_stats AS
SELECT
  count(*)                                                 AS total_users,
  count(*) FILTER (WHERE subscription_status = 'trial')    AS trial_count,
  count(*) FILTER (WHERE subscription_status = 'active')   AS active_count,
  count(*) FILTER (WHERE subscription_status = 'past_due') AS past_due_count,
  count(*) FILTER (WHERE subscription_status = 'inactive') AS inactive_count
FROM public.profiles;
DROP VIEW IF EXISTS public.churn_stats;
ALTER TABLE public.profiles DROP COLUMN IF EXISTS is_courtesy;
