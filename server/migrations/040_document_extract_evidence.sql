-- 040 — Proveniência de extração no DOCUMENTO de origem (aditiva, reversível).
-- Requisito: "registrar parser, versão e evidências da validação" ao importar um
-- extrato. Cada lançamento já aponta para o documento (transactions.document_id);
-- aqui gravamos, no próprio documento, QUAL parser/layout leu, sua VERSÃO e um
-- resumo da RECONCILIAÇÃO (evidência) — auditável e independente da fila de jobs.
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS extract_parser text;
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS extract_parser_version text;
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS extract_evidence jsonb;
