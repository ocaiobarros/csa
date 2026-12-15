-- Guarda o JID exato do WhatsApp de cada usuário (o mesmo de quando ele conversa
-- com o bot — normalmente um @lid). Envios PROATIVOS (bom dia, resumo, lembretes)
-- passam a usar esse JID, evitando o "Aguardando mensagem" que aparece quando se
-- envia para o número puro (@s.whatsapp.net) e a sessão de cripto está no @lid.

BEGIN;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS wa_jid text;

COMMIT;
