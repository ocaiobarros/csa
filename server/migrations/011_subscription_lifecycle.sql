-- Ciclo de vida da assinatura (Pix, sem recorrência automática).
--
-- last_alert_key: idempotência dos alertas de vencimento/carência. Guarda a
-- ÚLTIMA etiqueta enviada no formato "<data_vigencia>:<estagio>" (ex.:
-- "2026-08-09:pre-5"). Como a data de vigência muda a cada renovação, as
-- etiquetas se renovam sozinhas por ciclo. O job diário só envia um estágio se
-- ele for diferente do último enviado — evita mensagem repetida.

BEGIN;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS last_alert_key text;

COMMIT;
