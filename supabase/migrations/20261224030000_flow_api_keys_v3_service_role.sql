-- ============================================================
-- Zailom Flow — flow_api_keys (Public API v3) como migration
-- ------------------------------------------------------------
-- Até aqui o schema das chaves zf_live_ só existia como scripts
-- manuais em docs/ (flow-api-keys-setup.sql + flow-api-v2-scopes.sql
-- + flow-api-v3-scopes.sql), sem migration no repo. Esta migration
-- consolida os três, de forma IDEMPOTENTE (pode rodar em banco que
-- já executou os scripts manuais e em banco que nunca executou),
-- e corrige dois furos dos scripts v2/v3:
--
--   1. v2/v3 recriavam create_flow_api_key SEM a checagem de
--      membership e SEM GRANT/REVOKE: como DROP FUNCTION apaga os
--      grants e função nova nasce executável por PUBLIC, qualquer
--      anon/authenticated podia criar chave para QUALQUER workspace.
--      Aqui: authenticated só cria para workspace do qual é dono/
--      membro; service_role (provision-account) cria para qualquer
--      workspace; anon/public não executa.
--   2. O provisionamento automático (provision-account, service_role)
--      precisa executar a RPC — grant explícito para service_role.
--
-- Escopos v3: bots:read/run/write, flows:read/write,
-- sessions:read/write, workspace:read, instances:read, messages:send.
-- A chave automática do Booking usa workspace:read, instances:read,
-- bots:read e messages:send.
--
-- Não altera nem revoga chaves existentes.
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ------------------------------------------------------------
-- 1) Tabelas (setup) — só cria se ainda não existirem
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.flow_api_keys (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  created_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  key_prefix    TEXT NOT NULL,
  key_last_four TEXT NOT NULL,
  key_hash      TEXT NOT NULL UNIQUE,
  scopes        TEXT[] NOT NULL DEFAULT ARRAY['bots:read']::text[],
  expires_at    TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ,
  last_used_at  TIMESTAMPTZ,
  last_used_ip  INET,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT flow_api_keys_scope_check CHECK (
    scopes <@ ARRAY[
      'bots:read', 'bots:run', 'bots:write',
      'flows:read', 'flows:write',
      'sessions:read', 'sessions:write',
      'workspace:read', 'instances:read',
      'messages:send'
    ]::text[]
    AND array_length(scopes, 1) >= 1
  )
);

CREATE TABLE IF NOT EXISTS public.flow_api_key_audit (
  id            BIGSERIAL PRIMARY KEY,
  key_id        UUID REFERENCES public.flow_api_keys(id) ON DELETE SET NULL,
  workspace_id  UUID,
  event         TEXT NOT NULL,
  scope_used    TEXT,
  ip            INET,
  user_agent    TEXT,
  route         TEXT,
  status_code   INT,
  metadata      JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS flow_api_keys_workspace_idx
  ON public.flow_api_keys(workspace_id);
CREATE INDEX IF NOT EXISTS flow_api_keys_hash_idx
  ON public.flow_api_keys(key_hash);
-- Busca da rotação do provisionamento: automática ativa do workspace.
CREATE INDEX IF NOT EXISTS flow_api_keys_workspace_name_active_idx
  ON public.flow_api_keys(workspace_id, name)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS flow_api_key_audit_key_idx
  ON public.flow_api_key_audit(key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS flow_api_key_audit_ws_idx
  ON public.flow_api_key_audit(workspace_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.flow_api_keys TO authenticated;
GRANT ALL ON public.flow_api_keys TO service_role;
GRANT SELECT ON public.flow_api_key_audit TO authenticated;
GRANT ALL ON public.flow_api_key_audit TO service_role;
DO $$
BEGIN
  IF to_regclass('public.flow_api_key_audit_id_seq') IS NOT NULL THEN
    GRANT USAGE, SELECT ON SEQUENCE public.flow_api_key_audit_id_seq TO service_role;
  END IF;
END $$;

ALTER TABLE public.flow_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.flow_api_key_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "flow_api_keys read members" ON public.flow_api_keys;
CREATE POLICY "flow_api_keys read members" ON public.flow_api_keys
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.workspaces w
              WHERE w.id = workspace_id AND w.owner_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.workspace_members m
              WHERE m.workspace_id = flow_api_keys.workspace_id AND m.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "flow_api_keys insert members" ON public.flow_api_keys;
CREATE POLICY "flow_api_keys insert members" ON public.flow_api_keys
  FOR INSERT WITH CHECK (
    created_by = auth.uid() AND (
      EXISTS (SELECT 1 FROM public.workspaces w
                WHERE w.id = workspace_id AND w.owner_id = auth.uid())
      OR EXISTS (SELECT 1 FROM public.workspace_members m
                WHERE m.workspace_id = flow_api_keys.workspace_id AND m.user_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "flow_api_keys update members" ON public.flow_api_keys;
CREATE POLICY "flow_api_keys update members" ON public.flow_api_keys
  FOR UPDATE USING (
    EXISTS (SELECT 1 FROM public.workspaces w
              WHERE w.id = workspace_id AND w.owner_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.workspace_members m
              WHERE m.workspace_id = flow_api_keys.workspace_id AND m.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "flow_api_keys delete owner" ON public.flow_api_keys;
CREATE POLICY "flow_api_keys delete owner" ON public.flow_api_keys
  FOR DELETE USING (
    EXISTS (SELECT 1 FROM public.workspaces w
              WHERE w.id = workspace_id AND w.owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "flow_api_key_audit read members" ON public.flow_api_key_audit;
CREATE POLICY "flow_api_key_audit read members" ON public.flow_api_key_audit
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.workspaces w
              WHERE w.id = workspace_id AND w.owner_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.workspace_members m
              WHERE m.workspace_id = flow_api_key_audit.workspace_id AND m.user_id = auth.uid())
  );

-- Trigger updated_at, só se a função compartilhada existir neste banco.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'update_updated_at_column'
  ) THEN
    DROP TRIGGER IF EXISTS trg_flow_api_keys_updated_at ON public.flow_api_keys;
    CREATE TRIGGER trg_flow_api_keys_updated_at
      BEFORE UPDATE ON public.flow_api_keys
      FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
  END IF;
END $$;

-- ------------------------------------------------------------
-- 2) CHECK de escopos v3 (para tabela que já existia em v1/v2)
-- ------------------------------------------------------------
ALTER TABLE public.flow_api_keys
  DROP CONSTRAINT IF EXISTS flow_api_keys_scope_check;

ALTER TABLE public.flow_api_keys
  ADD CONSTRAINT flow_api_keys_scope_check CHECK (
    scopes <@ ARRAY[
      'bots:read', 'bots:run', 'bots:write',
      'flows:read', 'flows:write',
      'sessions:read', 'sessions:write',
      'workspace:read', 'instances:read',
      'messages:send'
    ]::text[]
    AND array_length(scopes, 1) >= 1
  );

-- ------------------------------------------------------------
-- 3) RPC create_flow_api_key
--    - service_role (provision-account): qualquer workspace,
--      created_by NULL.
--    - authenticated (UI): só dono/membro do workspace.
--    - SQL Editor/manual (sem JWT, sessão postgres): permitido,
--      como nos scripts manuais antigos.
--    - anon/public: sem EXECUTE.
--    Retorna o plaintext zf_live_<64 hex> UMA VEZ; grava só SHA-256.
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_flow_api_key(UUID, TEXT, TEXT[], TIMESTAMPTZ);

CREATE FUNCTION public.create_flow_api_key(
  _workspace_id UUID,
  _name         TEXT,
  _scopes       TEXT[] DEFAULT ARRAY['bots:read']::text[],
  _expires_at   TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  id            UUID,
  plaintext     TEXT,
  key_prefix    TEXT,
  key_last_four TEXT,
  scopes        TEXT[],
  expires_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid       UUID := auth.uid();
  v_role      TEXT := coalesce(auth.role(), '');
  v_id        UUID := gen_random_uuid();
  v_bytes     BYTEA;
  v_plaintext TEXT;
  v_prefix    TEXT;
  v_last_four TEXT;
  v_hash      TEXT;
BEGIN
  IF _workspace_id IS NULL THEN
    RAISE EXCEPTION 'workspace_id_required';
  END IF;

  IF _name IS NULL OR length(trim(_name)) < 3 THEN
    RAISE EXCEPTION 'name_too_short';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = _workspace_id) THEN
    RAISE EXCEPTION 'workspace_not_found';
  END IF;

  IF v_role = 'service_role' THEN
    v_uid := NULL;
  ELSIF v_uid IS NOT NULL THEN
    IF NOT (
      EXISTS (SELECT 1 FROM public.workspaces w
                WHERE w.id = _workspace_id AND w.owner_id = v_uid)
      OR EXISTS (SELECT 1 FROM public.workspace_members m
                WHERE m.workspace_id = _workspace_id AND m.user_id = v_uid)
    ) THEN
      RAISE EXCEPTION 'forbidden_workspace';
    END IF;
  ELSIF v_role = '' AND session_user IN ('postgres', 'supabase_admin') THEN
    v_uid := NULL;
  ELSE
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  IF _scopes IS NULL OR array_length(_scopes, 1) IS NULL THEN
    _scopes := ARRAY['bots:read']::text[];
  END IF;

  IF NOT (_scopes <@ ARRAY[
      'bots:read', 'bots:run', 'bots:write',
      'flows:read', 'flows:write',
      'sessions:read', 'sessions:write',
      'workspace:read', 'instances:read',
      'messages:send']::text[]) THEN
    RAISE EXCEPTION 'invalid_scope';
  END IF;

  BEGIN
    v_bytes := extensions.gen_random_bytes(32);
  EXCEPTION WHEN undefined_function THEN
    v_bytes := gen_random_bytes(32);
  END;

  v_plaintext := 'zf_live_' || encode(v_bytes, 'hex');
  v_prefix    := substr(v_plaintext, 1, 16);
  v_last_four := right(v_plaintext, 4);

  BEGIN
    v_hash := encode(extensions.digest(v_plaintext, 'sha256'), 'hex');
  EXCEPTION WHEN undefined_function THEN
    v_hash := encode(digest(v_plaintext, 'sha256'), 'hex');
  END;

  INSERT INTO public.flow_api_keys (
    id, workspace_id, created_by, name,
    key_prefix, key_last_four, key_hash,
    scopes, expires_at
  ) VALUES (
    v_id, _workspace_id, v_uid, trim(_name),
    v_prefix, v_last_four, v_hash,
    _scopes, _expires_at
  );

  INSERT INTO public.flow_api_key_audit (key_id, workspace_id, event, metadata)
  VALUES (v_id, _workspace_id, 'created', jsonb_build_object('name', trim(_name), 'scopes', _scopes));

  RETURN QUERY
    SELECT v_id, v_plaintext, v_prefix, v_last_four, _scopes, _expires_at, now();
END;
$$;

REVOKE ALL ON FUNCTION public.create_flow_api_key(UUID, TEXT, TEXT[], TIMESTAMPTZ) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_flow_api_key(UUID, TEXT, TEXT[], TIMESTAMPTZ) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 4) RPC revoke_flow_api_key (UI + service_role)
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.revoke_flow_api_key(UUID);

CREATE FUNCTION public.revoke_flow_api_key(_key_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_role TEXT := coalesce(auth.role(), '');
  v_ws   UUID;
BEGIN
  SELECT workspace_id INTO v_ws FROM public.flow_api_keys WHERE id = _key_id;
  IF v_ws IS NULL THEN RETURN FALSE; END IF;

  IF v_role <> 'service_role'
     AND NOT (v_role = '' AND session_user IN ('postgres', 'supabase_admin')) THEN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
    IF NOT (
      EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = v_ws AND w.owner_id = v_uid)
      OR EXISTS (SELECT 1 FROM public.workspace_members m WHERE m.workspace_id = v_ws AND m.user_id = v_uid)
    ) THEN
      RAISE EXCEPTION 'forbidden_workspace';
    END IF;
  END IF;

  UPDATE public.flow_api_keys
     SET revoked_at = now(), updated_at = now()
   WHERE id = _key_id AND revoked_at IS NULL;

  IF FOUND THEN
    INSERT INTO public.flow_api_key_audit (key_id, workspace_id, event)
    VALUES (_key_id, v_ws, 'revoked');
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_flow_api_key(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.revoke_flow_api_key(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 5) RPCs service_role only: validate + touch (flow-api)
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.validate_flow_api_key(TEXT);

CREATE FUNCTION public.validate_flow_api_key(_plaintext TEXT)
RETURNS TABLE (
  key_id       UUID,
  workspace_id UUID,
  scopes       TEXT[],
  is_valid     BOOLEAN,
  reason       TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_hash TEXT;
  v_row  public.flow_api_keys%ROWTYPE;
BEGIN
  IF _plaintext IS NULL OR _plaintext !~ '^zf_live_[a-f0-9]{64}$' THEN
    RETURN QUERY SELECT NULL::UUID, NULL::UUID, NULL::TEXT[], FALSE, 'malformed';
    RETURN;
  END IF;

  BEGIN
    v_hash := encode(extensions.digest(_plaintext, 'sha256'), 'hex');
  EXCEPTION WHEN undefined_function THEN
    v_hash := encode(digest(_plaintext, 'sha256'), 'hex');
  END;

  SELECT * INTO v_row FROM public.flow_api_keys WHERE key_hash = v_hash LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::UUID, NULL::UUID, NULL::TEXT[], FALSE, 'not_found';
    RETURN;
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT v_row.id, v_row.workspace_id, v_row.scopes, FALSE, 'revoked';
    RETURN;
  END IF;

  IF v_row.expires_at IS NOT NULL AND v_row.expires_at < now() THEN
    RETURN QUERY SELECT v_row.id, v_row.workspace_id, v_row.scopes, FALSE, 'expired';
    RETURN;
  END IF;

  RETURN QUERY SELECT v_row.id, v_row.workspace_id, v_row.scopes, TRUE, 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.validate_flow_api_key(TEXT) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_flow_api_key(TEXT) TO service_role;

DROP FUNCTION IF EXISTS public.touch_flow_api_key(UUID, INET);

CREATE FUNCTION public.touch_flow_api_key(_key_id UUID, _ip INET)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.flow_api_keys
     SET last_used_at = now(),
         last_used_ip = _ip
   WHERE id = _key_id;
$$;

REVOKE ALL ON FUNCTION public.touch_flow_api_key(UUID, INET) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_flow_api_key(UUID, INET) TO service_role;
