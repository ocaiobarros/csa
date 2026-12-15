-- Categoria PIX (receita): dinheiro recebido de pessoa física via Pix.
-- Atualiza o seed (novos usuários) e insere pra quem já existe.
CREATE OR REPLACE FUNCTION public.seed_default_categories() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.categories (user_id, name, type, color, keywords) VALUES
    (NEW.id, 'Alimentação',   'expense', '#f97316', ARRAY['mercado','ifood','restaurante','lanche','padaria']),
    (NEW.id, 'Transporte',    'expense', '#3b82f6', ARRAY['uber','99','gasolina','revisao','oficina']),
    (NEW.id, 'Moradia',       'expense', '#8b5cf6', ARRAY['aluguel','condominio','luz','agua','internet']),
    (NEW.id, 'Saúde',         'expense', '#ef4444', ARRAY['farmacia','medico','dentista','academia']),
    (NEW.id, 'Educação',      'expense', '#14b8a6', ARRAY['curso','faculdade','escola','livro']),
    (NEW.id, 'Lazer',         'expense', '#ec4899', ARRAY['cinema','viagem','netflix','show']),
    (NEW.id, 'Compras',       'expense', '#eab308', ARRAY['roupa','shopping','amazon','presente']),
    (NEW.id, 'Assinaturas',   'expense', '#6366f1', ARRAY['assinatura','icloud','chatgpt']),
    (NEW.id, 'Pet',           'expense', '#f59e0b', ARRAY['pet','veterinario','racao']),
    (NEW.id, 'Beleza',        'expense', '#d946ef', ARRAY['salao','cabelo','manicure','barbearia']),
    (NEW.id, 'Contas',        'expense', '#0ea5e9', ARRAY['cartao','fatura','boleto','imposto']),
    (NEW.id, 'Outros',        'expense', '#64748b', ARRAY[]::text[]),
    (NEW.id, 'PIX',           'income',  '#32BCAD', ARRAY['pix']),
    (NEW.id, 'Salário',       'income',  '#22c55e', ARRAY['salario','holerite','pagamento']),
    (NEW.id, 'Freelance',     'income',  '#84cc16', ARRAY['freela','bico','servico','projeto']),
    (NEW.id, 'Investimentos', 'income',  '#10b981', ARRAY['dividendo','rendimento','cripto']),
    (NEW.id, 'Vendas',        'income',  '#06b6d4', ARRAY['vendi','venda','revenda']),
    (NEW.id, 'Reembolso',     'income',  '#a3e635', ARRAY['reembolso','estorno','cashback']),
    (NEW.id, 'Outros',        'income',  '#64748b', ARRAY[]::text[])
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

-- Usuários existentes: insere PIX só pra quem ainda não tem.
INSERT INTO public.categories (user_id, name, type, color, keywords)
SELECT p.id, 'PIX', 'income', '#32BCAD', ARRAY['pix']::text[]
FROM public.profiles p
WHERE NOT EXISTS (
  SELECT 1 FROM public.categories c WHERE c.user_id = p.id AND c.name = 'PIX' AND c.type = 'income'
);
