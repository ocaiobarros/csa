-- Nome PRÓPRIO do assistente, escolhido pelo usuário (ex.: "Valquíria"). Opcional.
-- Deixa a interação mais pessoal: "Valquíria, gastei 10 no mercado". O bot funciona
-- com ou sem o nome; quando definido, o vocativo é removido da mensagem e o nome é
-- usado nas respostas/onboarding.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS assistant_name text;
