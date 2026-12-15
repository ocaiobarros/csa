-- Fase 2.5 (UI de revisão) — REGRAS DE CATEGORIA por usuário. Aprendidas quando o
-- usuário confirma/recategoriza um lançamento e opta por "criar regra". ADITIVA e REVERSÍVEL.
--   match_type = 'contains' (substring normalizada do favorecido/descrição).
--   Precedência: regra do usuário > regra automática global. Alta confiança (é escolha humana).
CREATE TABLE IF NOT EXISTS public.category_rules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL,
  match_type     text NOT NULL DEFAULT 'contains',
  pattern        text NOT NULL,                 -- normalizado (minúsculo, sem acento)
  category       text NOT NULL,
  movement_class text NOT NULL DEFAULT 'expense',
  hits           integer NOT NULL DEFAULT 0,    -- quantas vezes já casou (telemetria)
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_rule_mclass CHECK (movement_class IN ('expense','income','transfer','needs_review')),
  CONSTRAINT chk_rule_match  CHECK (match_type IN ('contains'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_category_rule ON public.category_rules (user_id, pattern);
CREATE INDEX IF NOT EXISTS idx_category_rules_user ON public.category_rules (user_id);
