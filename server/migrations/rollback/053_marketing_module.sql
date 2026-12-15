-- Rollback da 053. Remove o que a 053 adicionou, preservando a base da 052
-- (coupons/coupon_redemptions e CSA2MESES continuam íntegros).
DROP TABLE IF EXISTS public.marketing_audit;

DROP INDEX IF EXISTS public.idx_payment_orders_user_status;
DROP INDEX IF EXISTS public.idx_redemptions_influencer;
DROP INDEX IF EXISTS public.idx_redemptions_activated;
ALTER TABLE public.coupon_redemptions
  DROP COLUMN IF EXISTS influencer_id,
  DROP COLUMN IF EXISTS coupon_code_snapshot,
  DROP COLUMN IF EXISTS coupon_name_snapshot,
  DROP COLUMN IF EXISTS influencer_name_snapshot,
  DROP COLUMN IF EXISTS channel_snapshot,
  DROP COLUMN IF EXISTS benefit_unit_snapshot,
  DROP COLUMN IF EXISTS benefit_amount_snapshot;

DROP INDEX IF EXISTS public.idx_coupons_status;
DROP INDEX IF EXISTS public.idx_coupons_influencer;
ALTER TABLE public.coupons
  DROP CONSTRAINT IF EXISTS coupons_benefit_amount_pos,
  DROP CONSTRAINT IF EXISTS coupons_channel_influencer,
  DROP COLUMN IF EXISTS name,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS benefit_unit,
  DROP COLUMN IF EXISTS benefit_amount,
  DROP COLUMN IF EXISTS usage_limit_total,
  DROP COLUMN IF EXISTS usage_limit_per_user,
  DROP COLUMN IF EXISTS influencer_id,
  DROP COLUMN IF EXISTS channel,
  DROP COLUMN IF EXISTS internal_notes,
  DROP COLUMN IF EXISTS created_by,
  DROP COLUMN IF EXISTS updated_by,
  DROP COLUMN IF EXISTS revoked_at,
  DROP COLUMN IF EXISTS revoked_by,
  DROP COLUMN IF EXISTS revoke_reason,
  DROP COLUMN IF EXISTS archived_at;

DROP TABLE IF EXISTS public.influencers;
