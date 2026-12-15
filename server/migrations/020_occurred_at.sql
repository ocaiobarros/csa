-- Separa as três semânticas temporais que estavam confundidas:
--   occurred_at  = instante REAL da transação no banco (data + hora, quando houver)
--   imported_at  = quando o dado entrou no CSA-Infra+ Money
--   created_at   = quando o registro interno foi criado (metadata do sistema; já existia)
-- transaction_date (DATE) permanece como a data-granular usada em filtros/relatórios.
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS occurred_at timestamptz,
  ADD COLUMN IF NOT EXISTS occurred_time_precision text,   -- 'second' | 'date'
  ADD COLUMN IF NOT EXISTS imported_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_datetime_raw text;

-- Backfill honesto: dos lançamentos existentes só conhecemos a DATA (nunca a hora).
-- occurred_at recebe a data à meia-noite com precisão 'date' (NÃO é hora inventada;
-- a flag 'date' sinaliza que a hora é desconhecida). imported_at = created_at.
UPDATE public.transactions
  SET imported_at = COALESCE(imported_at, created_at),
      occurred_at = COALESCE(occurred_at, transaction_date::timestamptz),
      occurred_time_precision = COALESCE(occurred_time_precision, 'date')
  WHERE occurred_at IS NULL;
