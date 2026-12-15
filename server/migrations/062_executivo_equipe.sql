-- 062 (01/12/2026): perfis da equipe para a cobrança de prazos da cadeia de compras e pagamentos (src/executivo/equipe.ts).
ALTER TABLE public.exec_numeros DROP CONSTRAINT IF EXISTS exec_numeros_perfil_check;
ALTER TABLE public.exec_numeros ADD CONSTRAINT exec_numeros_perfil_check CHECK (perfil IN
  ('aprovacao', 'engenharia', 'manutencao', 'suprimentos_gestor', 'suprimentos_equipe', 'financeiro_gestor', 'financeiro_equipe'));
CREATE INDEX IF NOT EXISTS exec_numeros_glpi ON public.exec_numeros (glpi_id) WHERE ativo;
