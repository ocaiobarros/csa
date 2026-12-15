-- TM-012: durabilidade do ingresso WhatsApp. Persiste a mensagem crua ANTES de
-- responder 200 à Meta — se o processo cair entre o ack e o processamento, a
-- mensagem NÃO se perde (é reprocessada a partir daqui). PK por message_id
-- (wamid) também reforça a dedup do TM-003. Idempotente.
CREATE TABLE IF NOT EXISTS public.wa_inbound (
  message_id   text PRIMARY KEY,
  provider     text NOT NULL DEFAULT 'cloud',
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'received',   -- received | processed | failed
  attempts     integer NOT NULL DEFAULT 0,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  last_error   text
);
CREATE INDEX IF NOT EXISTS idx_wa_inbound_pending
  ON public.wa_inbound(received_at) WHERE status='received';
