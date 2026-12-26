-- Configurações reais + membros sincronizados do Booking.
-- Provisionado (booking_workspace_links source='booking') = somente leitura no Flow.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS owner_id UUID;
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo';
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'pt-BR';
UPDATE public.workspaces SET timezone='America/Sao_Paulo' WHERE timezone IS NULL OR timezone IN ('','america/saopaulo');
UPDATE public.workspaces SET language='pt-BR' WHERE language IS NULL OR language IN ('','BR');

ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_name TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_cnpj TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_email TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_phone TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_address TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_sector TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_website TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS company_logo_url TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS timezone TEXT;
ALTER TABLE public.booking_workspace_links ADD COLUMN IF NOT EXISTS language TEXT;

ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'flow';
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS external_company_id TEXT;
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS external_employee_id TEXT;
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS workspace_members_booking_employee_key
  ON public.workspace_members(workspace_id, external_company_id, external_employee_id)
  WHERE external_company_id IS NOT NULL AND external_employee_id IS NOT NULL;

-- Papel viewer (sincronizado do Booking / convite standalone).
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname, conrelid::regclass AS tbl FROM pg_constraint
           WHERE conrelid IN ('public.workspace_members'::regclass,'public.workspace_invites'::regclass)
             AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname); END LOOP;
END $$;
ALTER TABLE public.workspace_members ADD CONSTRAINT workspace_members_role_check
  CHECK (role IN ('owner','admin','editor','viewer'));
DO $$ BEGIN
  IF to_regclass('public.workspace_invites') IS NOT NULL THEN
    ALTER TABLE public.workspace_invites ADD CONSTRAINT workspace_invites_role_check
      CHECK (role IN ('admin','editor','viewer'));
  END IF;
END $$;

-- Empresa/workspace standalone: chave é o workspace (não o usuário).
CREATE TABLE IF NOT EXISTS public.companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID, name TEXT, cnpj TEXT, email TEXT, phone TEXT, address TEXT, sector TEXT, website TEXT, logo_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS cnpj TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS sector TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS website TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS companies_workspace_idx ON public.companies(workspace_id);

CREATE TABLE IF NOT EXISTS public.workspace_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID, workspace_name TEXT, timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo', language TEXT NOT NULL DEFAULT 'pt-BR',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
ALTER TABLE public.workspace_settings ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE;
ALTER TABLE public.workspace_settings ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE public.workspace_settings ADD COLUMN IF NOT EXISTS workspace_name TEXT;
ALTER TABLE public.workspace_settings ADD COLUMN IF NOT EXISTS timezone TEXT;
ALTER TABLE public.workspace_settings ADD COLUMN IF NOT EXISTS language TEXT;
ALTER TABLE public.workspace_settings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE public.workspace_settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS workspace_settings_workspace_idx ON public.workspace_settings(workspace_id);

CREATE TABLE IF NOT EXISTS public.user_notification_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
  notifications JSONB NOT NULL DEFAULT '{"email":true,"push":true,"system":true,"product":false,"marketing":false}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS user_notification_preferences_key
  ON public.user_notification_preferences(user_id, COALESCE(workspace_id,'00000000-0000-0000-0000-000000000000'::uuid));
ALTER TABLE public.user_notification_preferences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own notification preferences" ON public.user_notification_preferences;
CREATE POLICY "own notification preferences" ON public.user_notification_preferences
  FOR ALL TO authenticated USING (user_id=auth.uid()) WITH CHECK (user_id=auth.uid());

CREATE OR REPLACE FUNCTION public.is_booking_workspace(p_workspace_id UUID)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS (SELECT 1 FROM public.booking_workspace_links
                 WHERE workspace_id=p_workspace_id AND source='booking');
$$;
REVOKE ALL ON FUNCTION public.is_booking_workspace(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_booking_workspace(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_workspace_context(p_workspace_id UUID)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE v_role text; v_ws record; v_link record; v_company record; v_provisioned boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Você precisa estar logado.'; END IF;
  SELECT role INTO v_role FROM public.workspace_members
   WHERE workspace_id=p_workspace_id AND user_id=auth.uid() AND revoked_at IS NULL;
  IF v_role IS NULL THEN RAISE EXCEPTION 'Você não é membro deste workspace.'; END IF;
  SELECT id,name,slug,COALESCE(NULLIF(timezone,''),'America/Sao_Paulo') AS timezone,
         COALESCE(NULLIF(language,''),'pt-BR') AS language INTO v_ws
    FROM public.workspaces WHERE id=p_workspace_id;
  SELECT * INTO v_link FROM public.booking_workspace_links
   WHERE workspace_id=p_workspace_id AND source='booking' LIMIT 1;
  v_provisioned := FOUND;
  SELECT * INTO v_company FROM public.companies WHERE workspace_id=p_workspace_id
   ORDER BY updated_at DESC NULLS LAST LIMIT 1;
  RETURN jsonb_build_object(
    'provisioned', v_provisioned,
    'workspace', jsonb_build_object('id',v_ws.id,'name',COALESCE(NULLIF(v_link.company_name,''),v_ws.name),
      'slug',v_ws.slug,'role',v_role,
      'timezone',COALESCE(NULLIF(v_link.timezone,''),v_ws.timezone,'America/Sao_Paulo'),
      'language',COALESCE(NULLIF(v_link.language,''),v_ws.language,'pt-BR')),
    'company', CASE WHEN v_provisioned THEN jsonb_build_object(
        'name',COALESCE(NULLIF(v_link.company_name,''),v_ws.name,''),'cnpj',COALESCE(v_link.company_cnpj,''),
        'email',COALESCE(v_link.company_email,''),'phone',COALESCE(v_link.company_phone,''),
        'address',COALESCE(v_link.company_address,''),'sector',COALESCE(v_link.company_sector,''),
        'website',COALESCE(v_link.company_website,''),'logo_url',v_link.company_logo_url)
      ELSE jsonb_build_object('name',COALESCE(v_company.name,v_ws.name,''),'cnpj',COALESCE(v_company.cnpj,''),
        'email',COALESCE(v_company.email,''),'phone',COALESCE(v_company.phone,''),
        'address',COALESCE(v_company.address,''),'sector',COALESCE(v_company.sector,''),
        'website',COALESCE(v_company.website,''),'logo_url',v_company.logo_url) END);
END $$;

CREATE OR REPLACE FUNCTION public.assert_workspace_manager(p_workspace_id UUID)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.workspace_members
      WHERE workspace_id=p_workspace_id AND user_id=auth.uid() AND role IN ('owner','admin') AND revoked_at IS NULL)
  THEN RAISE EXCEPTION 'Somente proprietário ou administrador pode alterar.'; END IF;
  IF public.is_booking_workspace(p_workspace_id)
  THEN RAISE EXCEPTION 'Gerenciado pelo Zailom Booking — altere estes dados no Booking; aqui é somente leitura.'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.assert_workspace_manager(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.save_workspace_settings(p_workspace_id UUID,p_name TEXT,p_timezone TEXT,p_language TEXT)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF length(trim(COALESCE(p_name,'')))<2 THEN RAISE EXCEPTION 'Nome do workspace é obrigatório.'; END IF;
  UPDATE public.workspaces SET name=trim(p_name),
    timezone=COALESCE(NULLIF(trim(p_timezone),''),'America/Sao_Paulo'),
    language=COALESCE(NULLIF(trim(p_language),''),'pt-BR'), updated_at=now() WHERE id=p_workspace_id;
  IF EXISTS (SELECT 1 FROM public.workspace_settings WHERE workspace_id=p_workspace_id) THEN
    UPDATE public.workspace_settings SET user_id=auth.uid(),workspace_name=trim(p_name),
      timezone=COALESCE(NULLIF(trim(p_timezone),''),'America/Sao_Paulo'),
      language=COALESCE(NULLIF(trim(p_language),''),'pt-BR'),updated_at=now() WHERE workspace_id=p_workspace_id;
  ELSE
    INSERT INTO public.workspace_settings(workspace_id,user_id,workspace_name,timezone,language)
    VALUES(p_workspace_id,auth.uid(),trim(p_name),
      COALESCE(NULLIF(trim(p_timezone),''),'America/Sao_Paulo'),COALESCE(NULLIF(trim(p_language),''),'pt-BR'));
  END IF;
  RETURN jsonb_build_object('success',true);
END $$;

CREATE OR REPLACE FUNCTION public.save_company_settings(p_workspace_id UUID,p_company JSONB)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF EXISTS (SELECT 1 FROM public.companies WHERE workspace_id=p_workspace_id) THEN
    UPDATE public.companies SET user_id=auth.uid(),name=p_company->>'name',cnpj=p_company->>'cnpj',
      email=p_company->>'email',phone=p_company->>'phone',address=p_company->>'address',
      sector=p_company->>'sector',website=p_company->>'website',
      logo_url=COALESCE(p_company->>'logo_url',logo_url),updated_at=now() WHERE workspace_id=p_workspace_id;
  ELSE
    INSERT INTO public.companies(workspace_id,user_id,name,cnpj,email,phone,address,sector,website,logo_url)
    VALUES(p_workspace_id,auth.uid(),p_company->>'name',p_company->>'cnpj',p_company->>'email',
      p_company->>'phone',p_company->>'address',p_company->>'sector',p_company->>'website',p_company->>'logo_url');
  END IF;
  RETURN jsonb_build_object('success',true);
END $$;

CREATE OR REPLACE FUNCTION public.save_company_logo(p_workspace_id UUID,p_logo_url TEXT)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF EXISTS (SELECT 1 FROM public.companies WHERE workspace_id=p_workspace_id) THEN
    UPDATE public.companies SET logo_url=p_logo_url,updated_at=now() WHERE workspace_id=p_workspace_id;
  ELSE
    INSERT INTO public.companies(workspace_id,user_id,logo_url) VALUES(p_workspace_id,auth.uid(),p_logo_url);
  END IF;
  RETURN jsonb_build_object('success',true);
END $$;

CREATE OR REPLACE FUNCTION public.get_notification_preferences(p_workspace_id UUID DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT COALESCE((SELECT notifications FROM public.user_notification_preferences
    WHERE user_id=auth.uid() AND workspace_id IS NOT DISTINCT FROM p_workspace_id LIMIT 1),
    '{"email":true,"push":true,"system":true,"product":false,"marketing":false}'::jsonb);
$$;

CREATE OR REPLACE FUNCTION public.save_notification_preferences(p_workspace_id UUID,p_notifications JSONB)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Você precisa estar logado.'; END IF;
  IF p_workspace_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.workspace_members
      WHERE workspace_id=p_workspace_id AND user_id=auth.uid() AND revoked_at IS NULL)
  THEN RAISE EXCEPTION 'Você não é membro deste workspace.'; END IF;
  v := jsonb_build_object('email',COALESCE((p_notifications->>'email')::boolean,true),
    'push',COALESCE((p_notifications->>'push')::boolean,true),
    'system',COALESCE((p_notifications->>'system')::boolean,true),
    'product',COALESCE((p_notifications->>'product')::boolean,false),
    'marketing',COALESCE((p_notifications->>'marketing')::boolean,false));
  INSERT INTO public.user_notification_preferences(user_id,workspace_id,notifications)
  VALUES(auth.uid(),p_workspace_id,v)
  ON CONFLICT (user_id, COALESCE(workspace_id,'00000000-0000-0000-0000-000000000000'::uuid))
  DO UPDATE SET notifications=EXCLUDED.notifications,updated_at=now();
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.update_workspace_member_role(p_workspace_id UUID,p_user_id UUID,p_role TEXT)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF p_role NOT IN ('admin','editor','viewer') THEN RAISE EXCEPTION 'Papel inválido.'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspace_members WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND role='owner')
  THEN RAISE EXCEPTION 'O papel do proprietário não pode ser alterado aqui.'; END IF;
  UPDATE public.workspace_members SET role=p_role,updated_at=now()
   WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Membro não encontrado.'; END IF;
  RETURN jsonb_build_object('success',true);
END $$;

CREATE OR REPLACE FUNCTION public.remove_workspace_member(p_workspace_id UUID,p_user_id UUID)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF p_user_id=auth.uid() THEN RAISE EXCEPTION 'Você não pode remover a si mesmo.'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspace_members WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND role='owner')
  THEN RAISE EXCEPTION 'O proprietário não pode ser removido.'; END IF;
  DELETE FROM public.workspace_members WHERE workspace_id=p_workspace_id AND user_id=p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Membro não encontrado.'; END IF;
  DELETE FROM public.flow_workspace_credentials WHERE workspace_id=p_workspace_id AND user_id=p_user_id;
  RETURN jsonb_build_object('success',true);
END $$;

-- Senha contextual (workspace provisionado): confere a atual no hash e troca.
-- Sem credencial contextual, devolve code p/ o front usar Auth (signIn+updateUser).
CREATE OR REPLACE FUNCTION public.change_flow_workspace_password(p_workspace_id UUID,p_current TEXT,p_new TEXT)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE v record;
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success',false,'code','unauthenticated'); END IF;
  IF COALESCE(char_length(p_new),0)<8 OR octet_length(p_new)>72
  THEN RETURN jsonb_build_object('success',false,'code','weak_password','error','A nova senha precisa ter pelo menos 8 caracteres.'); END IF;
  SELECT * INTO v FROM public.flow_workspace_credentials
   WHERE workspace_id=p_workspace_id AND user_id=auth.uid() LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'code','no_contextual_credential'); END IF;
  IF extensions.crypt(p_current,v.password_hash) <> v.password_hash
  THEN RETURN jsonb_build_object('success',false,'code','wrong_current','error','Senha atual incorreta.'); END IF;
  UPDATE public.flow_workspace_credentials
     SET password_hash=extensions.crypt(p_new,extensions.gen_salt('bf')),updated_at=now() WHERE id=v.id;
  RETURN jsonb_build_object('success',true);
END $$;

-- Convite standalone aceita viewer e nunca em workspace provisionado.
CREATE OR REPLACE FUNCTION public.create_workspace_invite(target_workspace_slug text, invite_email text, invite_role text)
RETURNS TABLE (token TEXT) LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_workspace_id UUID; v_token TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Você precisa estar logado para convidar membros.'; END IF;
  IF invite_role NOT IN ('admin','editor','viewer') THEN RAISE EXCEPTION 'Cargo inválido para convite.'; END IF;
  SELECT w.id INTO v_workspace_id FROM public.workspaces w
    JOIN public.workspace_members wm ON wm.workspace_id=w.id
   WHERE w.slug=target_workspace_slug AND wm.user_id=auth.uid() AND wm.role IN ('owner','admin') LIMIT 1;
  IF v_workspace_id IS NULL THEN RAISE EXCEPTION 'Workspace não encontrado ou sem permissão.'; END IF;
  IF public.is_booking_workspace(v_workspace_id)
  THEN RAISE EXCEPTION 'Gerenciado pelo Zailom Booking — membros são sincronizados pelo Booking.'; END IF;
  INSERT INTO public.workspace_invites(workspace_id,email,role,invited_by)
  VALUES(v_workspace_id,lower(trim(invite_email)),invite_role,auth.uid())
  RETURNING workspace_invites.token INTO v_token;
  RETURN QUERY SELECT v_token;
END $$;

REVOKE ALL ON FUNCTION public.get_workspace_context(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_workspace_settings(UUID,TEXT,TEXT,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_company_settings(UUID,JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_company_logo(UUID,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_notification_preferences(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_notification_preferences(UUID,JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_workspace_member_role(UUID,UUID,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_workspace_member(UUID,UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.change_flow_workspace_password(UUID,TEXT,TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_workspace_context(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_workspace_settings(UUID,TEXT,TEXT,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_settings(UUID,JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_logo(UUID,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_notification_preferences(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_notification_preferences(UUID,JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_workspace_member_role(UUID,UUID,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_workspace_member(UUID,UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.change_flow_workspace_password(UUID,TEXT,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_workspace_invite(text,text,text) TO authenticated;
