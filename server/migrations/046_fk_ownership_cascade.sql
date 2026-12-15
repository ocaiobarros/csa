-- TM-005 (LGPD): tabelas criadas a partir da 025 têm user_id NOT NULL SEM FK para
-- users, então DELETE FROM users NÃO remove essas linhas (órfãos: contas, notas,
-- contatos com CPF, regras). Adiciona FK ON DELETE CASCADE.
--
-- SEGURANÇA: usa NOT VALID — a constraint passa a valer para novas linhas SEM
-- travar a tabela nem validar o histórico no deploy. A VALIDAÇÃO das linhas
-- existentes deve rodar DEPOIS de uma varredura/limpeza de órfãos (ver
-- 046b abaixo, comentada, e o RESOLUTION_35_FINDINGS.md). Idempotente.

DO $$
DECLARE
  t text;
  tbls text[] := ARRAY[
    'legacy_corrections','document_audit','category_rules','people',
    'accounts','account_audit','notes','note_audit'
  ];
BEGIN
  FOREACH t IN ARRAY tbls LOOP
    -- só age se a tabela existir e ainda não tiver a FK
    IF EXISTS (SELECT 1 FROM information_schema.tables
               WHERE table_schema='public' AND table_name=t)
       AND NOT EXISTS (SELECT 1 FROM pg_constraint
               WHERE conname = t || '_user_id_fkey') THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I '
        || 'FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE NOT VALID',
        t, t || '_user_id_fkey');
    END IF;
  END LOOP;
END $$;

-- Índice de apoio ao CASCADE (evita seq scan ao excluir usuário) — TM-032 correlato.
CREATE INDEX IF NOT EXISTS idx_legacy_corrections_user_fk ON public.legacy_corrections(user_id);
CREATE INDEX IF NOT EXISTS idx_category_rules_user_fk ON public.category_rules(user_id);
CREATE INDEX IF NOT EXISTS idx_people_user_fk ON public.people(user_id);
CREATE INDEX IF NOT EXISTS idx_accounts_user_fk ON public.accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_notes_user_fk ON public.notes(user_id);

-- PASSO 2 (rodar manualmente APÓS varredura de órfãos, fora do deploy automático):
--   ALTER TABLE public.<tabela> VALIDATE CONSTRAINT <tabela>_user_id_fkey;
-- Isso valida o histórico. Se falhar, há órfãos a tratar antes (DELETE/ANONYMIZE).
