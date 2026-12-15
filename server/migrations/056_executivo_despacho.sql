-- Despacho pelo WhatsApp (30/11/2026): a Helena mostra um pedido por vez até zerar.
BEGIN;
CREATE TABLE IF NOT EXISTS public.exec_despacho (
  fone            text PRIMARY KEY,
  filtro          text NOT NULL DEFAULT 'todos',     -- todos | criticos
  pulados         integer[] NOT NULL DEFAULT '{}',   -- validações puladas nesta rodada
  atual_ticket    integer,
  atual_validacao integer,
  decididos       integer NOT NULL DEFAULT 0,
  aprovado_valor  numeric NOT NULL DEFAULT 0,
  iniciado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
COMMIT;
