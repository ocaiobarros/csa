-- Fase B (paridade MF-008) — GESTÃO DE CATEGORIAS conectada ao domínio. A tabela
-- categories existia mas era órfã (não lida). Agora é a fonte das categorias do usuário
-- e suas PALAVRAS-CHAVE alimentam a classificação automática (via classify/userRules).
-- ADITIVA e REVERSÍVEL.
--   is_default  distingue categoria padrão do sistema (não removível) de personalizada.
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false;

-- a tabela era ÓRFÃ (não lida) e tinha duplicatas por (usuário, nome). Deduplica
-- mantendo a linha mais antiga de cada grupo, antes de impor a unicidade.
DELETE FROM public.categories c
 USING public.categories d
 WHERE c.user_id = d.user_id AND lower(c.name) = lower(d.name) AND c.ctid > d.ctid;

-- unicidade por (usuário, nome) — evita categoria duplicada.
CREATE UNIQUE INDEX IF NOT EXISTS uq_category_user_name ON public.categories (user_id, lower(name));
