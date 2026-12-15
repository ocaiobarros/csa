-- 065 (04/12/2026): perfil do Gerente de Manutenção (src/executivo/mgerente.ts): a Helena o mantém informado sobre os pedidos da
-- manutenção (kanban da CSA). exec_mk_visto guarda em que coluna cada pedido estava da última vez, para avisar o que mudou.
ALTER TABLE public.exec_numeros DROP CONSTRAINT IF EXISTS exec_numeros_perfil_check;
ALTER TABLE public.exec_numeros ADD CONSTRAINT exec_numeros_perfil_check CHECK (perfil IN
  ('aprovacao', 'engenharia', 'manutencao', 'suprimentos_gestor', 'suprimentos_equipe', 'financeiro_gestor', 'financeiro_equipe', 'manutencao_gestor'));
CREATE TABLE IF NOT EXISTS public.exec_mk_visto (
  numero_id  integer NOT NULL REFERENCES public.exec_numeros(id) ON DELETE CASCADE,
  chave      text NOT NULL,
  coluna     text NOT NULL,
  visto_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (numero_id, chave)
);
CREATE TABLE IF NOT EXISTS public.exec_mk_aviso (
  numero_id  integer PRIMARY KEY REFERENCES public.exec_numeros(id) ON DELETE CASCADE,
  avisado_em timestamptz NOT NULL DEFAULT now()
);
