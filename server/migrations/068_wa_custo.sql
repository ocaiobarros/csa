-- 068 (21/12/2026, pedido do Caio): trava de gasto da Meta. Cada mensagem cobrada (o webhook de status traz pricing.billable)
-- fica aqui com a categoria; a Helena soma o mês e, ao chegar no limite (WA_LIMITE_MENSAL_BRL, padrão R$ 300), para de mandar
-- modelos (as únicas mensagens pagas). wa_custo_aviso: avisos de 80% e 100% já entregues ao admin em cada mês.
CREATE TABLE IF NOT EXISTS public.wa_custo (
  wamid      text PRIMARY KEY,
  fone       text,
  categoria  text NOT NULL,
  tipo       text,
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_custo_criado_em_idx ON public.wa_custo (criado_em);
CREATE TABLE IF NOT EXISTS public.wa_custo_aviso (
  mes        text NOT NULL,
  nivel      integer NOT NULL,
  avisado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mes, nivel)
);
