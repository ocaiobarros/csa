-- Simplifica os status de plano para 4: trial, active, past_due, inactive.
-- Sem assinatura recorrente do Mercado Pago, 'canceled' e 'paused' não ocorrem;
-- quem por acaso estiver neles vira 'inactive'.

BEGIN;

UPDATE public.profiles
  SET subscription_status = 'inactive'
  WHERE subscription_status IN ('canceled', 'paused');

-- Recria a view de estatísticas sem as contagens de cancelados/pausados.
-- (CREATE OR REPLACE não remove colunas; por isso DROP + CREATE.)
DROP VIEW IF EXISTS public.subscription_stats;
CREATE VIEW public.subscription_stats AS
SELECT
  count(*)                                                 AS total_users,
  count(*) FILTER (WHERE subscription_status = 'trial')    AS trial_count,
  count(*) FILTER (WHERE subscription_status = 'active')   AS active_count,
  count(*) FILTER (WHERE subscription_status = 'past_due') AS past_due_count,
  count(*) FILTER (WHERE subscription_status = 'inactive') AS inactive_count
FROM public.profiles;

COMMIT;
