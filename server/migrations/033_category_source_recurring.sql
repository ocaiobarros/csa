-- Fase B — amplia chk_category_source para aceitar 'recurring' (lançamentos gerados por
-- recorrência/conta fixa). ADITIVO (só amplia valores aceitos) e reversível.
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS chk_category_source;
ALTER TABLE public.transactions ADD CONSTRAINT chk_category_source
  CHECK (category_source IS NULL OR category_source IN ('auto_rule','user_rule','manual','legacy_import','recurring'));
