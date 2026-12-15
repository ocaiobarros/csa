-- Informação adicional e cobrança pelo WhatsApp (30/11/2026): notas que vão para a observação interna da requisição no Omie.
-- Ficam aqui e saem pela rodada, juntas e uma por requisição a cada 70 s (o Omie não relê a mesma requisição em menos de 60 s;
-- duas gravações seguidas apagariam a primeira nota).
BEGIN;
CREATE TABLE IF NOT EXISTS public.exec_notas (
  id              bigserial PRIMARY KEY,
  requisicao_id   integer NOT NULL REFERENCES public.exec_requisicoes(id),
  tipo            text NOT NULL CHECK (tipo IN ('info', 'cobranca')),
  texto           text NOT NULL,
  autor           text NOT NULL,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  enviada_em      timestamptz,
  resultado       text
);
CREATE INDEX IF NOT EXISTS exec_notas_pendentes_idx ON public.exec_notas (requisicao_id) WHERE enviada_em IS NULL;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS nota_enviada_em timestamptz;

-- Conversa de "mandar mais informação" em andamento (uma por pessoa).
CREATE TABLE IF NOT EXISTS public.exec_info_estado (
  fone            text PRIMARY KEY,
  requisicao_id   integer NOT NULL REFERENCES public.exec_requisicoes(id),
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
COMMIT;
