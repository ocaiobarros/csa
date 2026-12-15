-- Fase B (paridade MF-007) — CONTAS MANUAIS. Alternativa ao Open Finance: o usuário
-- cadastra e mantém suas próprias contas (banco, tipo, saldo inicial, cor). Lançamentos
-- podem ser vinculados a uma conta → saldo por conta + consolidado. SEM integração
-- bancária. ADITIVA e REVERSÍVEL. Isolada por usuário.
CREATE TABLE IF NOT EXISTS public.accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL,
  name            text NOT NULL,
  institution     text,                            -- banco/instituição (texto livre)
  type            text NOT NULL DEFAULT 'checking', -- checking | savings | wallet | cash | other
  opening_balance numeric(14,2) NOT NULL DEFAULT 0,
  color           text NOT NULL DEFAULT '#64748b',
  archived_at     timestamptz,                     -- soft delete (arquiva sem apagar histórico)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_account_type CHECK (type IN ('checking','savings','wallet','cash','other'))
);
CREATE INDEX IF NOT EXISTS idx_accounts_user ON public.accounts (user_id) WHERE archived_at IS NULL;

-- Vínculo OPCIONAL lançamento → conta. ON DELETE SET NULL: arquivar/excluir a conta
-- NUNCA apaga o lançamento — só desfaz o vínculo (histórico preservado).
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS account_id uuid;
DO $$ BEGIN
  ALTER TABLE public.transactions ADD CONSTRAINT fk_tx_account FOREIGN KEY (account_id)
    REFERENCES public.accounts(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_tx_account ON public.transactions (account_id) WHERE account_id IS NOT NULL;

-- Auditoria de contas (criação/edição/arquivamento/restauração).
CREATE TABLE IF NOT EXISTS public.account_audit (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  uuid NOT NULL,
  user_id     uuid NOT NULL,
  action      text NOT NULL,              -- 'create' | 'update' | 'archive' | 'restore'
  detail      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_account_audit ON public.account_audit (account_id, created_at DESC);
