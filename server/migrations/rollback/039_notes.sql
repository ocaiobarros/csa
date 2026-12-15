-- ROLLBACK da 039. Manual.
DROP TABLE IF EXISTS public.note_audit;
DROP INDEX IF EXISTS public.idx_notes_search;
DROP INDEX IF EXISTS public.idx_notes_user;
DROP TABLE IF EXISTS public.notes;
