-- Cadastro mais completo: CPF e data de nascimento no perfil.
-- CPF guardado como 11 dígitos (sem máscara); único quando presente.

BEGIN;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS cpf text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS birth_date date;

-- CPF único (só quando preenchido) — não bloqueia perfis antigos sem CPF.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_cpf_key
  ON public.profiles (cpf) WHERE cpf IS NOT NULL;

-- Índice por mês/dia de nascimento acelera o relatório de aniversariantes.
CREATE INDEX IF NOT EXISTS idx_profiles_birth_month
  ON public.profiles (EXTRACT(MONTH FROM birth_date)) WHERE birth_date IS NOT NULL;

COMMIT;
