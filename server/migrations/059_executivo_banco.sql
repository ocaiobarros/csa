-- Banco de informações no disco (30/11/2026): marca quando a requisição foi arquivada (pasta, lista, fotos e índices).
BEGIN;
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS arquivado_em timestamptz;
COMMIT;
