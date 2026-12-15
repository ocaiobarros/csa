-- Inframais Executivo (30/11/2026): a Helena atende a diretoria pelo WhatsApp com os dados da CSA.
-- Quem pode usar é decidido pela CSA (celular cadastrado no GLPI + lista executivo_usuarios); aqui fica só o rastro.
BEGIN;

-- Pessoas atendidas. ativado_em = primeira mensagem dela (o consentimento: foi ela quem escreveu primeiro).
CREATE TABLE IF NOT EXISTS public.exec_contatos (
  fone            text PRIMARY KEY,            -- só dígitos, como a Meta entrega (ex.: 556781462379)
  glpi_id         integer NOT NULL,
  nome            text NOT NULL,
  ativado_em      timestamptz NOT NULL DEFAULT now(),
  ultima_msg_em   timestamptz,                 -- última mensagem DELA: abre a janela de 24 h da Meta
  pausado         boolean NOT NULL DEFAULT false, -- "pausar avisos"
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);

-- Cada aprovação avisada (para não repetir e para os lembretes).
CREATE TABLE IF NOT EXISTS public.exec_avisos (
  fone            text NOT NULL,
  validacao       integer NOT NULL,
  ticket          integer NOT NULL,
  nivel           integer NOT NULL DEFAULT 3,
  primeiro_em     timestamptz NOT NULL DEFAULT now(),
  ultimo_em       timestamptz NOT NULL DEFAULT now(),
  vezes           integer NOT NULL DEFAULT 1,
  resolvido_em    timestamptz,                 -- saiu da lista (decidido aqui ou no app)
  PRIMARY KEY (fone, validacao)
);

-- Conversa em andamento (ex.: pediu "Recusar", falta o motivo). Uma por pessoa; expira.
CREATE TABLE IF NOT EXISTS public.exec_estado (
  fone            text PRIMARY KEY,
  acao            text NOT NULL,               -- recusar | ajuste
  ticket          integer NOT NULL,
  validacao       integer NOT NULL,
  expira_em       timestamptz NOT NULL
);

-- Rastro de tudo que entrou e saiu (quem, quando, o quê, resultado).
CREATE TABLE IF NOT EXISTS public.exec_log (
  id              bigserial PRIMARY KEY,
  fone            text NOT NULL,
  direcao         text NOT NULL CHECK (direcao IN ('entrada', 'saida', 'acao')),
  tipo            text NOT NULL,
  ticket          integer,
  texto           text,
  resultado       jsonb,
  criado_em       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exec_log_fone_idx ON public.exec_log (fone, criado_em DESC);

-- Último resumo enviado (para não repetir o mesmo horário).
CREATE TABLE IF NOT EXISTS public.exec_resumos (
  fone            text NOT NULL,
  janela          text NOT NULL,               -- ex.: 2026-11-30@08:00
  enviado_em      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fone, janela)
);

COMMIT;
