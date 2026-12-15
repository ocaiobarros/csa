-- TM-028: revogação de sessão por troca de senha. Coluna nullable SEM default
-- (default now() invalidaria todas as sessões atuais no deploy). NULL = nunca
-- trocou → tokens permanecem válidos até a expiração. Após reset/alteração, o
-- app grava now() e tokens emitidos antes disso deixam de valer (middleware).
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
