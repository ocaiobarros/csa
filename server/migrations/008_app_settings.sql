-- Configurações do app editáveis pelo admin (preço, taxa do Mercado Pago).
-- Key-value simples em jsonb; a fonte da verdade do preço passa a ser o banco.

BEGIN;

CREATE TABLE IF NOT EXISTS public.app_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Semente com os valores atuais. mp_fee_percent = taxa do PIX no MP (%),
-- mp_fee_fixed = eventual taxa fixa por transação (R$).
INSERT INTO public.app_settings (key, value) VALUES
  ('subscription_price', '9.99'::jsonb),
  ('mp_fee_percent',     '0.99'::jsonb),
  ('mp_fee_fixed',       '0'::jsonb)
ON CONFLICT (key) DO NOTHING;

COMMIT;
