-- Módulo Cartões de Crédito: cartão é um PASSIVO, não uma categoria.
-- Uma compra no cartão NÃO baixa o caixa na hora — ela acumula na fatura do
-- ciclo (definido pelo dia de fechamento). Pagar a fatura é uma liquidação de
-- estado (a fatura vira 'paid'), não uma despesa nova. Isso elimina a dupla
-- contagem que acontecia quando a compra e o pagamento da fatura eram lançados
-- como duas despesas.
--
-- PCI: guardamos só um APELIDO do cartão. Nunca o número, CVV ou validade.

BEGIN;

-- ---------- Cartões ----------
CREATE TABLE IF NOT EXISTS public.credit_cards (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name         text NOT NULL,
  closing_day  smallint NOT NULL,               -- dia de fechamento (1..31)
  due_day      smallint NOT NULL,               -- dia de vencimento (1..31)
  credit_limit numeric(14,2),                    -- opcional; não usado na v1
  archived     boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_credit_cards_user ON public.credit_cards (user_id, archived);

DO $$ BEGIN
  ALTER TABLE public.credit_cards
    ADD CONSTRAINT credit_cards_closing_day_check CHECK (closing_day BETWEEN 1 AND 31);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.credit_cards
    ADD CONSTRAINT credit_cards_due_day_check CHECK (due_day BETWEEN 1 AND 31);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- Faturas (um ciclo por cartão) ----------
-- Persistimos a IDENTIDADE (closing_date) e o ESTADO (status/paid_*); o TOTAL é
-- derivado das transações da fatura (não guardamos soma, pra não drift-ar).
CREATE TABLE IF NOT EXISTS public.card_invoices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  card_id      uuid NOT NULL REFERENCES public.credit_cards(id) ON DELETE CASCADE,
  closing_date date NOT NULL,                    -- identidade do ciclo
  due_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'open',     -- 'open' | 'closed' | 'paid'
  paid_at      timestamptz,
  paid_amount  numeric(14,2),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- Uma fatura por (cartão, ciclo) — alvo do ON CONFLICT do ensureInvoice.
CREATE UNIQUE INDEX IF NOT EXISTS card_invoices_card_cycle_key
  ON public.card_invoices (card_id, closing_date);
CREATE INDEX IF NOT EXISTS idx_card_invoices_user
  ON public.card_invoices (user_id, status, due_date);

DO $$ BEGIN
  ALTER TABLE public.card_invoices
    ADD CONSTRAINT card_invoices_status_check CHECK (status IN ('open', 'closed', 'paid'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- Transações: tag do cartão + âncora de ciclo ----------
-- card_id: tag denormalizada (filtra/relata sem join).
-- invoice_id: âncora estável (o ciclo é resolvido uma vez no insert; mudar o dia
--   de fechamento depois NÃO re-arquiva compras antigas).
-- SET NULL é só rede de segurança — o app proíbe excluir cartão com transações.
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS card_id    uuid REFERENCES public.credit_cards(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS invoice_id uuid REFERENCES public.card_invoices(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_invoice
  ON public.transactions (invoice_id) WHERE invoice_id IS NOT NULL;

-- ---------- Lembrete de vencimento ----------
-- Mesmo caminho do task_id/charge_id: o worker de lembretes despacha sem saber a origem.
ALTER TABLE public.reminder_queue
  ADD COLUMN IF NOT EXISTS invoice_id uuid REFERENCES public.card_invoices(id) ON DELETE CASCADE;

COMMIT;
