-- Membros de duas origens + nome do workspace nunca é e-mail.
-- source: 'booking' (sincronizado, somente leitura), 'flow' (local, editável
-- no Flow) ou 'both' (as duas origens; sync do Booking revoga só a origem
-- Booking e a pessoa continua como membro local com local_role).
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'flow';
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS local_role TEXT;
UPDATE public.workspace_members SET local_role=role
 WHERE source='flow' AND local_role IS NULL AND role IN ('admin','editor','viewer');

-- Corrige workspace existente cujo nome expõe e-mail: usa a empresa do
-- Booking (booking_workspace_links.company_name), senão o nome do
-- proprietário, senão o slug legível. Nunca e-mail.
WITH fixed AS (
  SELECT w.id,
    COALESCE(
      NULLIF(btrim(regexp_replace(COALESCE(l.company_name,''),'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}','','g')),''),
      NULLIF(btrim(regexp_replace(COALESCE(p.display_name,''),'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}','','g')),''),
      initcap(replace(regexp_replace(w.slug,'^flow-',''),'-',' '))
    ) AS new_name
  FROM public.workspaces w
  LEFT JOIN public.booking_workspace_links l
    ON l.workspace_id=w.id AND l.source='booking'
  LEFT JOIN public.profiles p ON p.id=w.owner_id
  WHERE w.name ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
)
UPDATE public.workspaces w SET name=f.new_name, updated_at=now()
  FROM fixed f WHERE f.id=w.id AND f.new_name IS NOT NULL
    AND lower(f.new_name) <> 'workspace';
-- Vínculo Booking com company_name inválido (e-mail/vazio) recebe o nome já corrigido.
UPDATE public.booking_workspace_links l SET company_name=w.name
  FROM public.workspaces w
 WHERE w.id=l.workspace_id AND l.source='booking'
   AND (l.company_name IS NULL OR btrim(l.company_name)=''
        OR l.company_name ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}')
   AND w.name !~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}';

-- Contexto: nome exibido nunca expõe e-mail (empresa do Booking manda).
CREATE OR REPLACE FUNCTION public.get_workspace_context(p_workspace_id UUID)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE v_role text; v_ws record; v_link record; v_company record; v_provisioned boolean; v_name text;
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
  v_name := COALESCE(
    NULLIF(btrim(regexp_replace(COALESCE(v_link.company_name,''),'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}','','g')),''),
    NULLIF(btrim(regexp_replace(COALESCE(v_ws.name,''),'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}','','g')),''),
    initcap(replace(regexp_replace(v_ws.slug,'^flow-',''),'-',' ')));
  SELECT * INTO v_company FROM public.companies WHERE workspace_id=p_workspace_id
   ORDER BY updated_at DESC NULLS LAST LIMIT 1;
  RETURN jsonb_build_object(
    'provisioned', v_provisioned,
    'workspace', jsonb_build_object('id',v_ws.id,'name',v_name,
      'slug',v_ws.slug,'role',v_role,
      'timezone',COALESCE(NULLIF(v_link.timezone,''),v_ws.timezone,'America/Sao_Paulo'),
      'language',COALESCE(NULLIF(v_link.language,''),v_ws.language,'pt-BR')),
    'company', CASE WHEN v_provisioned THEN jsonb_build_object(
        'name',v_name,'cnpj',COALESCE(v_link.company_cnpj,''),
        'email',COALESCE(v_link.company_email,''),'phone',COALESCE(v_link.company_phone,''),
        'address',COALESCE(v_link.company_address,''),'sector',COALESCE(v_link.company_sector,''),
        'website',COALESCE(v_link.company_website,''),'logo_url',v_link.company_logo_url)
      ELSE jsonb_build_object('name',COALESCE(v_company.name,v_name,''),'cnpj',COALESCE(v_company.cnpj,''),
        'email',COALESCE(v_company.email,''),'phone',COALESCE(v_company.phone,''),
        'address',COALESCE(v_company.address,''),'sector',COALESCE(v_company.sector,''),
        'website',COALESCE(v_company.website,''),'logo_url',v_company.logo_url) END);
END $$;

-- Gerente (proprietário/admin) pode gerir membros LOCAIS mesmo em workspace
-- provisionado; dados da empresa/workspace seguem somente leitura.
CREATE OR REPLACE FUNCTION public.assert_workspace_manager(p_workspace_id UUID)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.workspace_members
      WHERE workspace_id=p_workspace_id AND user_id=auth.uid() AND role IN ('owner','admin') AND revoked_at IS NULL)
  THEN RAISE EXCEPTION 'Somente proprietário ou administrador pode alterar.'; END IF;
END $$;
CREATE OR REPLACE FUNCTION public.assert_workspace_settings_manager(p_workspace_id UUID)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF public.is_booking_workspace(p_workspace_id)
  THEN RAISE EXCEPTION 'Gerenciado pelo Zailom Booking — altere estes dados no Booking; aqui é somente leitura.'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.assert_workspace_settings_manager(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.save_workspace_settings(p_workspace_id UUID,p_name TEXT,p_timezone TEXT,p_language TEXT)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.assert_workspace_settings_manager(p_workspace_id);
  IF length(trim(COALESCE(p_name,'')))<2 THEN RAISE EXCEPTION 'Nome do workspace é obrigatório.'; END IF;
  IF p_name ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
  THEN RAISE EXCEPTION 'O nome do workspace não pode ser um e-mail.'; END IF;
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
  PERFORM public.assert_workspace_settings_manager(p_workspace_id);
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
  PERFORM public.assert_workspace_settings_manager(p_workspace_id);
  IF EXISTS (SELECT 1 FROM public.companies WHERE workspace_id=p_workspace_id) THEN
    UPDATE public.companies SET logo_url=p_logo_url,updated_at=now() WHERE workspace_id=p_workspace_id;
  ELSE
    INSERT INTO public.companies(workspace_id,user_id,logo_url) VALUES(p_workspace_id,auth.uid(),p_logo_url);
  END IF;
  RETURN jsonb_build_object('success',true);
END $$;

-- Lista com a origem de cada membro.
DROP FUNCTION IF EXISTS public.get_workspace_members(uuid);
CREATE FUNCTION public.get_workspace_members(target_workspace_id uuid)
RETURNS TABLE (user_id UUID, display_name TEXT, email TEXT, role TEXT,
               source TEXT, local_role TEXT, is_booking BOOLEAN, is_local BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public, auth AS $$
  SELECT wm.user_id, p.display_name, au.email, wm.role,
         COALESCE(wm.source,'flow'), wm.local_role,
         COALESCE(wm.source,'flow') IN ('booking','both'),
         COALESCE(wm.source,'flow') IN ('flow','both')
  FROM public.workspace_members wm
  JOIN auth.users au ON au.id = wm.user_id
  LEFT JOIN public.profiles p ON p.id = wm.user_id
  WHERE wm.workspace_id = target_workspace_id AND wm.revoked_at IS NULL
    AND public.is_workspace_member(target_workspace_id, auth.uid())
  ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END,
           wm.created_at ASC;
$$;
GRANT EXECUTE ON FUNCTION public.get_workspace_members(uuid) TO authenticated;

-- Editar papel: só a origem local. Membro só-Booking é somente leitura.
CREATE OR REPLACE FUNCTION public.update_workspace_member_role(p_workspace_id UUID,p_user_id UUID,p_role TEXT)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_source text;
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF p_role NOT IN ('admin','editor','viewer') THEN RAISE EXCEPTION 'Papel inválido.'; END IF;
  SELECT source INTO v_source FROM public.workspace_members
   WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND revoked_at IS NULL;
  IF v_source IS NULL THEN RAISE EXCEPTION 'Membro não encontrado.'; END IF;
  IF v_source='booking'
  THEN RAISE EXCEPTION 'Membro sincronizado pelo Zailom Booking — o papel dele é definido no Booking.'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspace_members WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND role='owner')
  THEN RAISE EXCEPTION 'O papel do proprietário não pode ser alterado aqui.'; END IF;
  UPDATE public.workspace_members
     SET local_role=p_role,
         role=CASE WHEN source='both' THEN role ELSE p_role END,
         updated_at=now()
   WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND revoked_at IS NULL;
  RETURN jsonb_build_object('success',true,'source',v_source);
END $$;

-- Remover: só a origem local. 'both' vira só-Booking; 'flow' sai de vez.
CREATE OR REPLACE FUNCTION public.remove_workspace_member(p_workspace_id UUID,p_user_id UUID)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_source text;
BEGIN
  PERFORM public.assert_workspace_manager(p_workspace_id);
  IF p_user_id=auth.uid() THEN RAISE EXCEPTION 'Você não pode remover a si mesmo.'; END IF;
  SELECT source INTO v_source FROM public.workspace_members
   WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND revoked_at IS NULL;
  IF v_source IS NULL THEN RAISE EXCEPTION 'Membro não encontrado.'; END IF;
  IF v_source='booking'
  THEN RAISE EXCEPTION 'Membro sincronizado pelo Zailom Booking — remova a permissão dele no Booking.'; END IF;
  IF EXISTS (SELECT 1 FROM public.workspace_members WHERE workspace_id=p_workspace_id AND user_id=p_user_id AND role='owner')
  THEN RAISE EXCEPTION 'O proprietário não pode ser removido.'; END IF;
  IF v_source='both' THEN
    UPDATE public.workspace_members SET source='booking', local_role=NULL, updated_at=now()
     WHERE workspace_id=p_workspace_id AND user_id=p_user_id;
    RETURN jsonb_build_object('success',true,'removed','local_origin');
  END IF;
  DELETE FROM public.workspace_members WHERE workspace_id=p_workspace_id AND user_id=p_user_id;
  DELETE FROM public.flow_workspace_credentials WHERE workspace_id=p_workspace_id AND user_id=p_user_id;
  RETURN jsonb_build_object('success',true,'removed','member');
END $$;

-- Convidar membro local: permitido também em workspace provisionado
-- (ele existe só no Flow; o sync do Booking não apaga membros locais).
CREATE OR REPLACE FUNCTION public.create_workspace_invite(target_workspace_slug text, invite_email text, invite_role text)
RETURNS TABLE (token TEXT) LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_workspace_id UUID; v_token TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Você precisa estar logado para convidar membros.'; END IF;
  IF invite_role NOT IN ('admin','editor','viewer') THEN RAISE EXCEPTION 'Cargo inválido para convite.'; END IF;
  IF lower(trim(COALESCE(invite_email,''))) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  THEN RAISE EXCEPTION 'Informe um e-mail válido para o convite.'; END IF;
  SELECT w.id INTO v_workspace_id FROM public.workspaces w
    JOIN public.workspace_members wm ON wm.workspace_id=w.id
   WHERE w.slug=target_workspace_slug AND wm.user_id=auth.uid()
     AND wm.role IN ('owner','admin') AND wm.revoked_at IS NULL LIMIT 1;
  IF v_workspace_id IS NULL THEN RAISE EXCEPTION 'Workspace não encontrado ou sem permissão.'; END IF;
  INSERT INTO public.workspace_invites(workspace_id,email,role,invited_by)
  VALUES(v_workspace_id,lower(trim(invite_email)),invite_role,auth.uid())
  RETURNING workspace_invites.token INTO v_token;
  RETURN QUERY SELECT v_token;
END $$;

-- Aceitar convite marca a origem local sem apagar a origem Booking.
CREATE OR REPLACE FUNCTION public.accept_invitation(invitation_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_invite public.workspace_invites%ROWTYPE;
  v_workspace public.workspaces%ROWTYPE;
  v_email TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('error', 'Você precisa estar logado para aceitar este convite.');
  END IF;
  v_email := lower(COALESCE(auth.jwt() ->> 'email', ''));
  SELECT * INTO v_invite FROM public.workspace_invites WHERE token = invitation_token LIMIT 1;
  IF v_invite.id IS NULL THEN
    RETURN jsonb_build_object('error', 'Convite não encontrado.');
  END IF;
  IF v_invite.status <> 'pending' OR v_invite.accepted_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'Este convite já foi utilizado.');
  END IF;
  IF v_invite.expires_at < now() THEN
    UPDATE public.workspace_invites SET status = 'expired' WHERE id = v_invite.id;
    RETURN jsonb_build_object('error', 'Este convite expirou.');
  END IF;
  IF lower(v_invite.email) <> v_email THEN
    RETURN jsonb_build_object('error', 'Este convite foi enviado para outro e-mail.');
  END IF;
  INSERT INTO public.workspace_members (workspace_id, user_id, role, source, local_role, revoked_at)
  VALUES (v_invite.workspace_id, auth.uid(), v_invite.role, 'flow', v_invite.role, NULL)
  ON CONFLICT (workspace_id, user_id) DO UPDATE SET
    source = CASE WHEN public.workspace_members.source IN ('booking','both') THEN 'both' ELSE 'flow' END,
    local_role = EXCLUDED.local_role,
    role = CASE WHEN public.workspace_members.source IN ('booking','both')
                THEN public.workspace_members.role ELSE EXCLUDED.role END,
    revoked_at = NULL,
    updated_at = now();
  UPDATE public.workspace_invites SET status = 'accepted', accepted_at = now() WHERE id = v_invite.id;
  SELECT * INTO v_workspace FROM public.workspaces WHERE id = v_invite.workspace_id;
  RETURN jsonb_build_object(
    'workspace_name', v_workspace.name,
    'workspace_slug', v_workspace.slug,
    'role', v_invite.role
  );
END $$;

REVOKE ALL ON FUNCTION public.get_workspace_context(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_workspace_member_role(UUID,UUID,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_workspace_member(UUID,UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_workspace_context(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_workspace_member_role(UUID,UUID,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_workspace_member(UUID,UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_workspace_invite(text,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_invitation(text) TO authenticated;
