-- IA sugere categoria (quando as regras não pegam): o lançamento fica em revisão
-- (category_status='needs_review') com a categoria sugerida e category_source=
-- 'ai_suggested' — o usuário confirma com 1 toque. Estende o CHECK para aceitar a
-- nova fonte sem quebrar as existentes.
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS chk_category_source;
ALTER TABLE public.transactions ADD CONSTRAINT chk_category_source
  CHECK (category_source IS NULL OR category_source = ANY (ARRAY[
    'auto_rule','user_rule','manual','legacy_import','recurring','ai_suggested'
  ]));
