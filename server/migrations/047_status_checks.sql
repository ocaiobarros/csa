-- TM-022: status de assinatura é campo crítico de receita/acesso sem CHECK — um
-- typo grava valor inválido silenciosamente. Adiciona CHECK NOT VALID (vale para
-- novas escritas sem travar/validar o histórico no deploy). VALIDAÇÃO posterior
-- manual após confirmar que os valores existentes conferem. Idempotente.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='profiles_subscription_status_chk') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_subscription_status_chk
      CHECK (subscription_status IN ('trial','active','past_due','inactive')) NOT VALID;
  END IF;
END $$;

-- PASSO 2 (manual, após conferência): ALTER TABLE public.profiles VALIDATE CONSTRAINT profiles_subscription_status_chk;
