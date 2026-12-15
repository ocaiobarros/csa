-- Auditoria de direção: de onde a IA tirou entrada/saída de cada lançamento.
-- Valores: signed_amount | dc_suffix | credit_debit_column | description | null.
-- Evidência estrutural (sinal/sufixo/coluna) é forte; 'description' é fraca.
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS direction_evidence text;
