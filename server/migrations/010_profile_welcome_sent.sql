-- Marca quando a mensagem de boas-vindas do WhatsApp já foi enviada, para que ela
-- saia EXATAMENTE UMA VEZ na primeira ativação paga — mesmo que os dois caminhos
-- de ativação (webhook do MP e a rede de segurança do poll) disparem juntos. A
-- reivindicação atômica (UPDATE ... WHERE welcome_sent_at IS NULL RETURNING) só
-- deixa um deles ganhar.

BEGIN;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS welcome_sent_at timestamptz;

COMMIT;
