-- Recebimento da peça (30/11/2026): o solicitante confirma pelo WhatsApp que a peça chegou e manda a foto dela recebida e instalada.
BEGIN;
ALTER TABLE public.exec_evidencias ADD COLUMN IF NOT EXISTS fase text NOT NULL DEFAULT 'referencia' CHECK (fase IN ('referencia', 'recebida', 'instalada'));
ALTER TABLE public.exec_evidencias ADD COLUMN IF NOT EXISTS anexado_omie_em timestamptz;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS recebida_em timestamptz;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS instalada_em timestamptz;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS lembretes_instalacao integer NOT NULL DEFAULT 0;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS lembrete_instalacao_em timestamptz;

-- Conversa de recebimento em andamento (uma por pessoa).
CREATE TABLE IF NOT EXISTS public.exec_recebimento (
  fone            text PRIMARY KEY,
  requisicao_id   integer NOT NULL REFERENCES public.exec_requisicoes(id),
  fase            text NOT NULL CHECK (fase IN ('recebida', 'instalada')),
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
-- as fotos de referência das requisições já abertas foram anexadas no Omie na abertura
UPDATE public.exec_evidencias SET anexado_omie_em = criado_em WHERE requisicao_id IS NOT NULL AND anexado_omie_em IS NULL;
COMMIT;
