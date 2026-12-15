-- 066 (04/12/2026): o número que aparece no Omie (cNumero) da requisição; cod_omie é o código interno (codReqCompra), que
-- ninguém acha na tela do Omie. Mensagens mostram numero_omie (ou o da situação vinda da CSA) e só na falta o código interno.
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS numero_omie text;
