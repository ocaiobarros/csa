-- MF-012 (multiusuário): compartilhamento GRANULAR por recurso. Modelo ADITIVO —
-- o user_id de cada recurso continua sendo o dono; esta tabela concede acesso
-- (viewer/editor) a OUTRO usuário sobre um recurso específico. Nenhuma migração de
-- dados existente; nada é compartilhado por padrão.

BEGIN;

CREATE TABLE IF NOT EXISTS public.resource_shares (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_type  text NOT NULL,                         -- 'note' | 'project' | 'account' | ...
  resource_id    uuid NOT NULL,
  owner_user_id  uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  member_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role           text NOT NULL CHECK (role IN ('viewer','editor')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  CONSTRAINT resource_shares_no_self CHECK (owner_user_id <> member_user_id)
);

-- Um único compartilhamento ATIVO por (recurso, membro) — reconvidar atualiza o papel.
CREATE UNIQUE INDEX IF NOT EXISTS ux_resource_shares_active
  ON public.resource_shares (resource_type, resource_id, member_user_id)
  WHERE status = 'active';
-- Lookups: "o que foi compartilhado comigo" (membro) e "quem tem acesso a isto" (recurso).
CREATE INDEX IF NOT EXISTS ix_resource_shares_member
  ON public.resource_shares (member_user_id, resource_type) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ix_resource_shares_resource
  ON public.resource_shares (resource_type, resource_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ix_resource_shares_owner
  ON public.resource_shares (owner_user_id) WHERE status = 'active';

-- Trilha de auditoria de compartilhamento (convite/alteração/revogação).
CREATE TABLE IF NOT EXISTS public.share_audit (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_type  text NOT NULL,
  resource_id    uuid NOT NULL,
  actor_user_id  uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,   -- quem executou
  target_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,           -- membro afetado
  action         text NOT NULL,                          -- 'share' | 'revoke' | 'role_change'
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_share_audit_resource ON public.share_audit (resource_type, resource_id);

COMMIT;
