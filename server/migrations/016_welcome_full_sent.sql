-- Boas-vindas em duas etapas no provedor Cloud API:
--   welcome_sent_at       -> template curto de ativação (entregue fora da janela)
--   welcome_full_sent_at  -> boas-vindas COMPLETA (texto livre), disparada na 1a
--                            interação do cliente (dentro da janela de 24h).
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS welcome_full_sent_at timestamptz;
