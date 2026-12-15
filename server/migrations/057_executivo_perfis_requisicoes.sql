-- Inframais Executivo (30/11/2026): perfis de número (aprovação, engenharia, manutenção) e requisições pelo WhatsApp.
BEGIN;

-- Números cadastrados no painel. canon = DDD + 8 dígitos (o WhatsApp às vezes manda sem o nono dígito).
CREATE TABLE IF NOT EXISTS public.exec_numeros (
  id              serial PRIMARY KEY,
  canon           text NOT NULL UNIQUE,
  fone_digitado   text NOT NULL,
  fone_wa         text,                         -- como a Meta entrega (depois da primeira mensagem)
  perfil          text NOT NULL CHECK (perfil IN ('aprovacao', 'engenharia', 'manutencao')),
  nome            text NOT NULL,
  email           text,
  glpi_id         integer,                      -- aprovação: em nome de quem aprova
  glpi_nome       text,
  codigo          text,                         -- aprovação: código que a própria pessoa devolve
  codigo_enviado_em timestamptz,
  confirmado_em   timestamptz,
  ativo           boolean NOT NULL DEFAULT true,
  criado_por      text,
  criado_em       timestamptz NOT NULL DEFAULT now()
);

-- Rascunho da requisição em conversa (um por pessoa).
CREATE TABLE IF NOT EXISTS public.exec_rascunho (
  fone            text PRIMARY KEY,
  dados           jsonb NOT NULL DEFAULT '{}'::jsonb,
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);

-- Requisições abertas pelo WhatsApp e o acompanhamento.
CREATE TABLE IF NOT EXISTS public.exec_requisicoes (
  id              serial PRIMARY KEY,
  ref             text NOT NULL UNIQUE,
  fone            text NOT NULL,
  perfil          text NOT NULL,
  nome            text NOT NULL,
  empresa         text NOT NULL,
  projeto_cod     bigint,
  projeto_nome    text,
  itens           jsonb NOT NULL,
  nivel           integer NOT NULL,
  equipamento     text,
  prefixo         text,
  observacao      text,
  fotos_token     text,
  fotos           integer NOT NULL DEFAULT 0,
  cod_omie        bigint,
  etapa           text NOT NULL DEFAULT 'requisicao',
  situacao        jsonb,
  avisado_em      timestamptz,
  comprovante_entregue boolean NOT NULL DEFAULT false,
  encerrada       boolean NOT NULL DEFAULT false,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exec_requisicoes_abertas_idx ON public.exec_requisicoes (encerrada, fone);

COMMIT;
