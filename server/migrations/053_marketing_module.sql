-- Módulo de Marketing: Cupons administráveis + Influenciadores + atribuição.
-- EVOLUI a estrutura da 052 (não recria). Preserva CSA2MESES e seus redemptions.
-- Fonte de verdade financeira continua sendo payment_orders (não duplica receita).

-- ============================================================ INFLUENCERS
CREATE TABLE IF NOT EXISTS public.influencers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL,                       -- nome real/interno
  public_name       text,                                -- nome público/artístico
  handle            text,                                -- @handle
  platform          text NOT NULL DEFAULT 'instagram'
                      CHECK (platform IN ('instagram','tiktok','youtube','whatsapp','other')),
  contact           text,
  status            text NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active','paused','archived')),
  partnership_start date,
  partnership_end   date,
  notes             text,
  -- Modelo comercial (só cálculo administrativo; NÃO paga automaticamente):
  commercial_model  text NOT NULL DEFAULT 'none'
                      CHECK (commercial_model IN ('none','fixed','cpa','revshare','hybrid')),
  fixed_cost        numeric(12,2) CHECK (fixed_cost IS NULL OR fixed_cost >= 0),
  cpa_amount        numeric(12,2) CHECK (cpa_amount IS NULL OR cpa_amount >= 0),
  revshare_percent  numeric(5,2)  CHECK (revshare_percent IS NULL OR (revshare_percent >= 0 AND revshare_percent <= 100)),
  commission_period text,                                -- ex.: "first_payment" | "12_months" (livre, documentado)
  created_by        uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_by        uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  archived_at       timestamptz,
  CHECK (partnership_end IS NULL OR partnership_start IS NULL OR partnership_end >= partnership_start)
);
CREATE INDEX IF NOT EXISTS idx_influencers_status ON public.influencers(status);

-- ============================================================ COUPONS (evolução)
ALTER TABLE public.coupons
  ADD COLUMN IF NOT EXISTS name                 text,
  ADD COLUMN IF NOT EXISTS status               text NOT NULL DEFAULT 'active'
                             CHECK (status IN ('draft','scheduled','active','paused','expired','revoked','archived')),
  ADD COLUMN IF NOT EXISTS benefit_unit         text NOT NULL DEFAULT 'month'
                             CHECK (benefit_unit IN ('day','month')),
  ADD COLUMN IF NOT EXISTS benefit_amount       integer,           -- generaliza benefit_months
  ADD COLUMN IF NOT EXISTS usage_limit_total    integer CHECK (usage_limit_total IS NULL OR usage_limit_total > 0),
  ADD COLUMN IF NOT EXISTS usage_limit_per_user integer NOT NULL DEFAULT 1 CHECK (usage_limit_per_user > 0),
  ADD COLUMN IF NOT EXISTS influencer_id        uuid REFERENCES public.influencers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS channel              text NOT NULL DEFAULT 'own'
                             CHECK (channel IN ('own','influencer')),
  ADD COLUMN IF NOT EXISTS internal_notes       text,
  ADD COLUMN IF NOT EXISTS created_by           uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by           uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at           timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by           uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoke_reason        text,
  ADD COLUMN IF NOT EXISTS archived_at          timestamptz;

-- Backfill a partir dos dados existentes (idempotente).
UPDATE public.coupons SET benefit_amount = benefit_months WHERE benefit_amount IS NULL;
UPDATE public.coupons SET benefit_unit = 'month'          WHERE benefit_unit IS NULL;
UPDATE public.coupons SET name = COALESCE(name, description, 'Campanha ' || code);
-- Status coerente com o estado atual (active + dentro da janela → active; senão expired/paused).
UPDATE public.coupons SET status = CASE
    WHEN NOT active THEN 'paused'
    WHEN activation_ends_at IS NOT NULL AND activation_ends_at < now() THEN 'expired'
    WHEN activation_starts_at IS NOT NULL AND activation_starts_at > now() THEN 'scheduled'
    ELSE 'active' END
  WHERE status IS NULL OR status = 'active';   -- só ajusta os default; não sobrescreve edições futuras
UPDATE public.coupons SET channel = CASE WHEN influencer_id IS NULL THEN 'own' ELSE 'influencer' END;

-- benefit_amount vira obrigatório e positivo após o backfill; benefit_months (legado
-- da 052) passa a ser OPCIONAL — a fonte de verdade agora é benefit_amount+benefit_unit
-- (cupons em dias não têm "meses"). Mantido só para retrocompat/rollback.
ALTER TABLE public.coupons ALTER COLUMN benefit_amount SET NOT NULL;
ALTER TABLE public.coupons ALTER COLUMN benefit_months DROP NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coupons_benefit_amount_pos') THEN
    ALTER TABLE public.coupons ADD CONSTRAINT coupons_benefit_amount_pos CHECK (benefit_amount > 0);
  END IF;
  -- Coerência canal × influencer_id.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coupons_channel_influencer') THEN
    ALTER TABLE public.coupons ADD CONSTRAINT coupons_channel_influencer CHECK (
      (channel = 'own' AND influencer_id IS NULL) OR (channel = 'influencer' AND influencer_id IS NOT NULL)
    );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_coupons_status       ON public.coupons(status);
CREATE INDEX IF NOT EXISTS idx_coupons_influencer   ON public.coupons(influencer_id);

-- ============================================ COUPON_REDEMPTIONS (snapshot imutável)
-- Preserva a atribuição histórica mesmo se o cupom/influencer mudar de nome ou for arquivado.
-- influencer_id no redemption é dado HISTÓRICO: ON DELETE RESTRICT impede apagar um
-- influenciador com aquisições atribuídas (preserva a atribuição). Fluxo normal arquiva.
ALTER TABLE public.coupon_redemptions
  ADD COLUMN IF NOT EXISTS influencer_id            uuid REFERENCES public.influencers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS coupon_code_snapshot     text,
  ADD COLUMN IF NOT EXISTS coupon_name_snapshot     text,
  ADD COLUMN IF NOT EXISTS influencer_name_snapshot text,
  ADD COLUMN IF NOT EXISTS channel_snapshot         text,
  ADD COLUMN IF NOT EXISTS benefit_unit_snapshot    text,
  ADD COLUMN IF NOT EXISTS benefit_amount_snapshot  integer;

-- Backfill dos snapshots dos redemptions existentes a partir do cupom/influencer atual.
-- Repara SE QUALQUER snapshot estiver nulo (não só o código) — idempotente.
UPDATE public.coupon_redemptions r SET
    coupon_code_snapshot     = COALESCE(r.coupon_code_snapshot, c.code),
    coupon_name_snapshot     = COALESCE(r.coupon_name_snapshot, c.name),
    influencer_name_snapshot = COALESCE(r.influencer_name_snapshot, i.name),
    channel_snapshot         = COALESCE(r.channel_snapshot, c.channel),
    benefit_unit_snapshot    = COALESCE(r.benefit_unit_snapshot, c.benefit_unit),
    benefit_amount_snapshot  = COALESCE(r.benefit_amount_snapshot, c.benefit_amount),
    influencer_id            = COALESCE(r.influencer_id, c.influencer_id)
  FROM public.coupons c LEFT JOIN public.influencers i ON i.id = c.influencer_id
 WHERE c.id = r.coupon_id
   AND (r.coupon_code_snapshot IS NULL OR r.coupon_name_snapshot IS NULL
        OR r.channel_snapshot IS NULL OR r.benefit_unit_snapshot IS NULL
        OR r.benefit_amount_snapshot IS NULL
        OR (c.influencer_id IS NOT NULL AND r.influencer_name_snapshot IS NULL));

CREATE INDEX IF NOT EXISTS idx_redemptions_influencer ON public.coupon_redemptions(influencer_id);
CREATE INDEX IF NOT EXISTS idx_redemptions_activated  ON public.coupon_redemptions(activated_at);

-- ============================================================ AUDITORIA
CREATE TABLE IF NOT EXISTS public.marketing_audit (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL CHECK (entity_type IN ('coupon','influencer')),
  entity_id   uuid NOT NULL,
  action      text NOT NULL,                             -- create|update|pause|resume|revoke|archive|duplicate|delete
  actor       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  before      jsonb,
  after       jsonb,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_marketing_audit_entity ON public.marketing_audit(entity_type, entity_id, created_at DESC);

-- Índice para atribuição de receita (pagamentos por usuário/estado/data).
CREATE INDEX IF NOT EXISTS idx_payment_orders_user_status ON public.payment_orders(user_id, status, approved_at);
