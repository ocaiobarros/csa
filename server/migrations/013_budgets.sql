-- Metas de orçamento por categoria ("põe um teto de 1000 em alimentação").
-- O bot avisa quando o gasto do mês na categoria cruza 80% e 100% da meta.

BEGIN;

CREATE TABLE IF NOT EXISTS public.budgets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  category   text NOT NULL,
  amount     numeric NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, category)
);
CREATE INDEX IF NOT EXISTS idx_budgets_user ON public.budgets(user_id);

COMMIT;
