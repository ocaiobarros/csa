-- 063 (01/12/2026): requisição de peça para equipamento (src/executivo/peca.ts): equipamento do cadastro da CSA, plaqueta,
-- horímetro/hodômetro, e por item o código da peça, a marca, a especificação, as fotos e o produto do Omie.
ALTER TABLE public.exec_evidencias DROP CONSTRAINT IF EXISTS exec_evidencias_fase_check;
ALTER TABLE public.exec_evidencias ADD CONSTRAINT exec_evidencias_fase_check CHECK (fase IN ('referencia', 'recebida', 'instalada', 'plaqueta', 'horimetro', 'peca'));
ALTER TABLE public.exec_evidencias ADD COLUMN IF NOT EXISTS item_ordem int;
ALTER TABLE public.exec_evidencias ADD COLUMN IF NOT EXISTS lido jsonb;

ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS tipo text NOT NULL DEFAULT 'material';
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS equip_id int;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS equip jsonb;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS leitura numeric(12,1);
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS leitura_unidade text;
CREATE INDEX IF NOT EXISTS exec_requisicoes_prefixo ON public.exec_requisicoes (prefixo) WHERE prefixo IS NOT NULL;

ALTER TABLE public.exec_req_itens ADD COLUMN IF NOT EXISTS codigo_peca text;
ALTER TABLE public.exec_req_itens ADD COLUMN IF NOT EXISTS marca text;
ALTER TABLE public.exec_req_itens ADD COLUMN IF NOT EXISTS especificacao text;
ALTER TABLE public.exec_req_itens ADD COLUMN IF NOT EXISTS produto_codigo text;
ALTER TABLE public.exec_req_itens ADD COLUMN IF NOT EXISTS produto_desc text;
ALTER TABLE public.exec_req_itens ADD COLUMN IF NOT EXISTS sugestoes jsonb;
ALTER TABLE public.exec_req_itens ADD COLUMN IF NOT EXISTS sem_foto boolean NOT NULL DEFAULT false;
