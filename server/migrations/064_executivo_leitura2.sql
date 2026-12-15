-- 064 (01/12/2026): segundo medidor da requisição de peça (caminhão de obra controlado por horas: também o km).
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS leitura2 numeric(12,1);
ALTER TABLE public.exec_requisicoes ADD COLUMN IF NOT EXISTS leitura2_unidade text;
