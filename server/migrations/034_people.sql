-- Fase B (paridade MF-005) — PESSOAS/CONTATOS. Entidade com papéis (pagador/recebedor/
-- ambos/contato), pessoa física ou jurídica, documento opcional. Base para vincular a
-- cobranças e transações. ADITIVA e REVERSÍVEL. Isolada por usuário.
CREATE TABLE IF NOT EXISTS public.people (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  name        text NOT NULL,
  role        text NOT NULL DEFAULT 'both',   -- 'payer' | 'payee' | 'both' | 'contact'
  is_company  boolean NOT NULL DEFAULT false,
  document    text,                            -- CPF/CNPJ (opcional)
  phone       text,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_person_role CHECK (role IN ('payer','payee','both','contact'))
);
CREATE INDEX IF NOT EXISTS idx_people_user ON public.people (user_id, name);

-- Vínculo OPCIONAL de cobrança → pessoa (a cobrança mantém counterparty_name como texto
-- livre; person_id enriquece quando o usuário escolhe um contato). ON DELETE SET NULL:
-- excluir a pessoa não apaga a cobrança, só desfaz o vínculo.
ALTER TABLE public.charges ADD COLUMN IF NOT EXISTS person_id uuid;
DO $$ BEGIN
  ALTER TABLE public.charges ADD CONSTRAINT fk_charge_person FOREIGN KEY (person_id)
    REFERENCES public.people(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_charges_person ON public.charges (person_id) WHERE person_id IS NOT NULL;
