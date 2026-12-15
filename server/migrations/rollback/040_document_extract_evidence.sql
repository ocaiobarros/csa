-- ROLLBACK da 040. Manual.
ALTER TABLE public.documents DROP COLUMN IF EXISTS extract_evidence;
ALTER TABLE public.documents DROP COLUMN IF EXISTS extract_parser_version;
ALTER TABLE public.documents DROP COLUMN IF EXISTS extract_parser;
