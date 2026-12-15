-- Campanha promocional de cupons (feature CSA2MESES). Estrutura mínima
-- reutilizável: coupons + coupon_redemptions. Benefício = período grátis (meses).
-- Deadline em UTC-4 fixo (timezone de negócio do produto, lib/time.ts).

CREATE TABLE IF NOT EXISTS public.coupons (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                 text NOT NULL,
  code_normalized      text NOT NULL,               -- upper(trim(code)) — chave case-insensitive
  description          text,
  benefit_type         text NOT NULL DEFAULT 'free_period' CHECK (benefit_type IN ('free_period')),
  benefit_months       integer NOT NULL CHECK (benefit_months > 0),
  active               boolean NOT NULL DEFAULT true,
  new_users_only       boolean NOT NULL DEFAULT true,
  activation_starts_at timestamptz,                 -- NULL = sem início mínimo
  activation_ends_at   timestamptz,                 -- deadline de ATIVAÇÃO (NULL = sem prazo)
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  -- Invariantes de integridade (o resgate depende delas serem verdade):
  CHECK (code_normalized = upper(btrim(code))),                                  -- normalização consistente
  CHECK (activation_starts_at IS NULL OR activation_ends_at IS NULL
         OR activation_ends_at >= activation_starts_at)                          -- janela coerente
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_coupons_code_normalized ON public.coupons(code_normalized);

CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id         uuid NOT NULL REFERENCES public.coupons(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  activated_at      timestamptz NOT NULL DEFAULT now(),
  benefit_starts_at timestamptz NOT NULL,
  benefit_ends_at   timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','revoked')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (benefit_ends_at > benefit_starts_at),        -- benefício sempre tem duração positiva
  -- UM resgate por usuário por cupom (barreira anti-duplicidade e anti-concorrência)
  UNIQUE (coupon_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_user ON public.coupon_redemptions(user_id);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon ON public.coupon_redemptions(coupon_id);

-- Seed idempotente da campanha. Deadline: 22/10/2026 23:59:59.999 em UTC-4
-- (= 2026-10-23 03:59:59.999999 UTC). ON CONFLICT preserva edições posteriores do admin.
INSERT INTO public.coupons (code, code_normalized, description, benefit_type, benefit_months, active, new_users_only, activation_starts_at, activation_ends_at)
VALUES ('CSA2MESES','CSA2MESES','2 meses grátis para novos usuários','free_period',2,true,true,
        NULL, '2026-10-23 03:59:59.999999+00'::timestamptz)
ON CONFLICT (code_normalized) DO NOTHING;
