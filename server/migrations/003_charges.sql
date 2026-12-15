-- Módulo Cobranças: o que tenho a receber e a pagar.
-- Diferente de transactions (que é dinheiro que JÁ entrou/saiu): aqui é
-- promessa de dinheiro, com vencimento e alguém do outro lado.

BEGIN;

CREATE TABLE IF NOT EXISTS public.charges (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  direction         text NOT NULL,
  counterparty_name text NOT NULL,
  amount            numeric(14,2) NOT NULL,
  due_date          date,
  status            text NOT NULL DEFAULT 'open',
  description       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_charges_user      ON public.charges (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_charges_user_dir  ON public.charges (user_id, direction, status);
CREATE INDEX IF NOT EXISTS idx_charges_due       ON public.charges (due_date) WHERE due_date IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE public.charges
    ADD CONSTRAINT charges_direction_check CHECK (direction IN ('receivable', 'payable'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.charges
    ADD CONSTRAINT charges_status_check CHECK (status IN ('open', 'paid', 'overdue'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.charges ADD CONSTRAINT charges_amount_check CHECK (amount > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Mesmo caminho do task_id: o worker de lembretes despacha sem saber a origem.
ALTER TABLE public.reminder_queue
  ADD COLUMN IF NOT EXISTS charge_id uuid REFERENCES public.charges(id) ON DELETE CASCADE;

COMMIT;
