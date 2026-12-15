-- Evidências das requisições (30/11/2026): as FOTOS que o solicitante mandou (com impressão digital) e os ITENS de cada requisição
-- em linhas próprias, com a máquina (prefixo/equipamento). Base do futuro catálogo de itens com código próprio e do cadastro de
-- equipamentos (requisição por equipamento). Áudio e texto da conversa não são guardados aqui.
BEGIN;

CREATE TABLE IF NOT EXISTS public.exec_evidencias (
  id              bigserial PRIMARY KEY,
  fone            text NOT NULL,
  requisicao_id   integer REFERENCES public.exec_requisicoes(id),
  tipo            text NOT NULL CHECK (tipo IN ('foto', 'documento')),
  texto           text,
  arquivo         text,                 -- caminho relativo na pasta de evidências
  mime            text,
  bytes           integer,
  sha256          text,
  wamid           text,
  descartada_em   timestamptz,          -- conversa cancelada: fica guardada, mas não entra na próxima requisição
  criado_em       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exec_evidencias_req_idx ON public.exec_evidencias (requisicao_id);
CREATE INDEX IF NOT EXISTS exec_evidencias_soltas_idx ON public.exec_evidencias (fone) WHERE requisicao_id IS NULL;
CREATE INDEX IF NOT EXISTS exec_evidencias_sha_idx ON public.exec_evidencias (sha256);

CREATE TABLE IF NOT EXISTS public.exec_req_itens (
  id              bigserial PRIMARY KEY,
  requisicao_id   integer NOT NULL REFERENCES public.exec_requisicoes(id),
  ordem           integer NOT NULL,
  descricao       text NOT NULL,        -- como ficou na requisição
  qtde            numeric NOT NULL,
  unidade         text,
  prefixo         text,                 -- máquina (futuro cadastro de equipamentos)
  equipamento     text,
  obra_cod        bigint,
  item_codigo     text,                 -- código próprio do catálogo (etapa 2)
  omie_produto    bigint,               -- produto que o comprador associou no Omie
  omie_descricao  text,
  preco_unit      numeric,              -- preço do pedido de compra
  fornecedor      text,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (requisicao_id, ordem)
);

CREATE INDEX IF NOT EXISTS exec_req_itens_prefixo_idx ON public.exec_req_itens (prefixo);

COMMIT;
