-- Mesa de aprovação (30/11/2026): link pessoal mandado pela Helena no WhatsApp.
-- O link (token) vale 12 h; o primeiro aparelho que abre fica com a sessão (cookie), e o link não serve em outro aparelho.
BEGIN;
CREATE TABLE IF NOT EXISTS public.exec_mesa_links (
  token_hash      text PRIMARY KEY,            -- sha256 do token do link
  fone            text NOT NULL,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  expira_em       timestamptz NOT NULL,
  sessao_hash     text,                        -- sha256 do cookie do aparelho que abriu primeiro
  aberto_em       timestamptz,
  ultimo_uso_em   timestamptz
);
CREATE INDEX IF NOT EXISTS exec_mesa_links_sessao_idx ON public.exec_mesa_links (sessao_hash);
COMMIT;
