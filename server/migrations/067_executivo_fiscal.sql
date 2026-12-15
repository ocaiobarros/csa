-- 067 (09/12/2026): perfil Fiscal (cadastro de itens): a Helena avisa no WhatsApp quando entra item novo na fila da fiscal da CSA
-- e lembra o que está esperando (src/executivo/fiscal.ts). exec_fiscal_visto: que ficha já foi avisada a cada número.
ALTER TABLE public.exec_numeros DROP CONSTRAINT IF EXISTS exec_numeros_perfil_check;
ALTER TABLE public.exec_numeros ADD CONSTRAINT exec_numeros_perfil_check CHECK (perfil IN
  ('aprovacao', 'engenharia', 'manutencao', 'suprimentos_gestor', 'suprimentos_equipe', 'financeiro_gestor', 'financeiro_equipe', 'manutencao_gestor', 'fiscal'));
CREATE TABLE IF NOT EXISTS public.exec_fiscal_visto (
  numero_id  integer NOT NULL REFERENCES public.exec_numeros(id) ON DELETE CASCADE,
  ficha      integer NOT NULL,
  avisado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (numero_id, ficha)
);
CREATE TABLE IF NOT EXISTS public.exec_fiscal_aviso (
  numero_id  integer PRIMARY KEY REFERENCES public.exec_numeros(id) ON DELETE CASCADE,
  avisado_em timestamptz NOT NULL DEFAULT now()
);
