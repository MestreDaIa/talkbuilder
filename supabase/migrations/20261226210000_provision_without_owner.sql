-- Provisionamento sem proprietário: empresa criada no Booking antes de
-- classificar dono/sócio chega ao Flow com email/owner null. O workspace
-- nasce aguardando proprietário (owner_id NULL, nenhum membro humano
-- inventado) e já recebe a chave zf_live_ para sincronizar membros depois.
-- Idempotente; aplicar ANTES de redeployar provision-account/flow-api.

ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS owner_id UUID;
ALTER TABLE public.workspaces ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo';
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'pt-BR';

-- Membros sincronizados: chave idempotente company_id + employee_id e
-- revogação sem apagar histórico (pending_access = linha com revoked_at).
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'flow';
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS external_company_id TEXT;
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS external_employee_id TEXT;
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS workspace_members_booking_employee_key
  ON public.workspace_members(workspace_id, external_company_id, external_employee_id)
  WHERE external_company_id IS NOT NULL AND external_employee_id IS NOT NULL;

COMMENT ON COLUMN public.workspaces.owner_id IS
  'NULL = workspace aguardando proprietário (provisionado pelo Booking sem dono classificado).';
