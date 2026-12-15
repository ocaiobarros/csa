-- Via dupla do Google Agenda: além de empurrar itens do app → Google (origin='push'),
-- agora também trazemos eventos criados direto no Google → app como COMPROMISSOS
-- (origin='pull'), para o assistente conhecer e LEMBRAR o usuário desses eventos.
--
-- Uma linha de google_synced_events com origin='pull' mapeia um evento do Google para o
-- compromisso que criamos a partir dele (ref_id = id do compromisso). O push ignora os
-- compromissos de origem 'pull' (não devolve pro Google o que veio de lá) e o delete de
-- eventos órfãos do push só olha linhas 'push'.
ALTER TABLE public.google_synced_events
  ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'push';

-- Busca por evento do Google (dedup do pull) e varredura por origem.
CREATE INDEX IF NOT EXISTS google_synced_events_user_origin_idx
  ON public.google_synced_events (user_id, origin);
CREATE INDEX IF NOT EXISTS google_synced_events_gid_idx
  ON public.google_synced_events (user_id, google_event_id);
