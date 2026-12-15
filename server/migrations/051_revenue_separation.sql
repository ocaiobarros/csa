-- TM-021: separar assinante PAGANTE de CORTESIA/manual, para o produto não
-- apresentar concessões como receita. Flag is_courtesy + views recompostas.
-- (A receita EFETIVAMENTE RECEBIDA continua sendo conciliada com o Mercado Pago —
--  ver COMMERCIAL_RECONCILIATION; isto separa apenas o que é interno.)
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_courtesy boolean NOT NULL DEFAULT false;

DROP VIEW IF EXISTS public.subscription_stats;
CREATE VIEW public.subscription_stats AS
SELECT
  count(*)                                                              AS total_users,
  count(*) FILTER (WHERE subscription_status = 'trial')                 AS trial_count,
  count(*) FILTER (WHERE subscription_status = 'active')                AS active_count,
  count(*) FILTER (WHERE subscription_status = 'active' AND NOT is_courtesy) AS paying_count,
  count(*) FILTER (WHERE subscription_status = 'active' AND is_courtesy)     AS courtesy_count,
  count(*) FILTER (WHERE subscription_status = 'past_due')              AS past_due_count,
  count(*) FILTER (WHERE subscription_status = 'inactive')              AS inactive_count
FROM public.profiles;

-- churn_stats estava morta (filtrava status nunca escrito). Recompõe com sinais
-- REAIS do estado atual dos perfis.
-- Mantém os nomes legados (churned_30d/past_due_30d) para não quebrar o painel,
-- mas com valores REAIS do estado atual (antes filtravam status nunca escrito → 0).
DROP VIEW IF EXISTS public.churn_stats;
CREATE VIEW public.churn_stats AS
SELECT
  (SELECT count(*) FROM public.profiles WHERE subscription_status = 'inactive') AS churned_30d,
  (SELECT count(*) FROM public.profiles WHERE subscription_status = 'past_due') AS past_due_30d,
  (SELECT count(*) FROM public.profiles WHERE subscription_status = 'inactive') AS inactive_total,
  (SELECT count(*) FROM public.profiles WHERE subscription_status = 'past_due') AS past_due_current;
