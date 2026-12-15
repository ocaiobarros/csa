-- ROLLBACK da 033. Volta a constraint sem 'recurring' (exige que não haja linhas 'recurring').
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS chk_category_source;
ALTER TABLE public.transactions ADD CONSTRAINT chk_category_source
  CHECK (category_source IS NULL OR category_source IN ('auto_rule','user_rule','manual','legacy_import'));
