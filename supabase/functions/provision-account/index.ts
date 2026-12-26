import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
const API = "https://api.cloudflare.com/client/v4";

function normalizeHostname(value: string): string {
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  if (!/^flow-[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.zailom\.com$/.test(host)) {
    throw new Error("Hostname Flow inválido. Esperado: flow-<identificador>.zailom.com");
  }
  return host;
}

/**
 * Creates or reconciles the dedicated Flow DNS record.
 * Each tenant receives an individual CNAME; Booking's wildcard record is untouched.
 */
async function ensureFlowDnsRecord(input: string): Promise<{ hostname: string; record_id: string }> {
  const hostname = normalizeHostname(input);
  const token = Deno.env.get("FLOW_CLOUDFLARE_API_TOKEN") || "";
  const zoneId = Deno.env.get("FLOW_CLOUDFLARE_ZONE_ID") || "";
  const target = (Deno.env.get("FLOW_CLOUDFLARE_TARGET") || "flow-builder.zailom.com").trim().toLowerCase();

  if (!token || !zoneId) {
    throw new Error("Cloudflare do Flow não configurado: defina FLOW_CLOUDFLARE_API_TOKEN e FLOW_CLOUDFLARE_ZONE_ID nos secrets do projeto Supabase.");
  }
  if (!/^[a-z0-9.-]+$/.test(target) || target === hostname) {
    throw new Error("FLOW_CLOUDFLARE_TARGET inválido.");
  }

  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const query = new URLSearchParams({ name: hostname });
  const listResponse = await fetch(`${API}/zones/${encodeURIComponent(zoneId)}/dns_records?${query}`, { headers });
  const list = await listResponse.json().catch(() => null);
  if (!listResponse.ok || !list?.success) {
    throw new Error(`Cloudflare: não foi possível consultar o DNS (${list?.errors?.[0]?.message || listResponse.status}).`);
  }

  const records = Array.isArray(list.result) ? list.result : [];
  const existing = records.find((record: { type?: string }) => record.type === "CNAME") || null;
  if (records.some((record: { type?: string }) => record.type !== "CNAME")) {
    throw new Error(`Cloudflare: já existe um registro DNS que não é CNAME para ${hostname}; remova ou ajuste esse registro antes do provisionamento.`);
  }
  const payload = { type: "CNAME", name: hostname, content: target, ttl: 1, proxied: true };
  const url = existing
    ? `${API}/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(existing.id)}`
    : `${API}/zones/${encodeURIComponent(zoneId)}/dns_records`;
  const response = await fetch(url, {
    method: existing ? "PATCH" : "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success || !result?.result?.id) {
    throw new Error(`Cloudflare: falha ao ${existing ? "atualizar" : "criar"} o DNS de ${hostname} (${result?.errors?.[0]?.message || response.status}).`);
  }
  return { hostname, record_id: result.result.id };
}


const ALLOWED_ORIGINS = ["https://booking.zailom.com", "https://zailom-booking.lovable.app"];
function corsHeaders(origin: string | null): HeadersInit {
  const allow = origin && (ALLOWED_ORIGINS.includes(origin) || origin.endsWith(".lovable.app")) ? origin : ALLOWED_ORIGINS[0];
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Max-Age": "86400", Vary: "Origin" };
}
function json(status: number, body: unknown, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...corsHeaders(origin) } });
}
function decode(input: string): Uint8Array {
  const padded = input + "=".repeat((4 - input.length % 4) % 4);
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
async function verify(token: string, secret: string) {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false as const, reason: "Formato JWT inválido" };
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!await crypto.subtle.verify("HMAC", key, decode(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]))) return { ok: false as const, reason: "Assinatura inválida" };
    const payload = JSON.parse(new TextDecoder().decode(decode(parts[1])));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return { ok: false as const, reason: "Token expirado" };
    return { ok: true as const };
  } catch { return { ok: false as const, reason: "Erro ao validar token" }; }
}
function cleanSlug(value: unknown) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
}


function publicWorkspaceName(body:any,slug:string):string{
  // Nome do workspace = nome da empresa (Booking). NUNCA e-mail nem display_name
  // da pessoa: display_name é do proprietário, não da empresa.
  const raw=String(body?.company_name||body?.workspace_name||body?.workspace?.name||body?.company?.name||"").trim();
  const cleaned=raw.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"").replace(/\s+Workspace$/i,"").replace(/\s+/g," ").trim();
  if(cleaned && cleaned.toLowerCase()!=="workspace") return cleaned;
  const fromSlug=slug.replace(/^flow-/,"").split("-").filter(Boolean).map((w:string)=>w.charAt(0).toUpperCase()+w.slice(1)).join(" ");
  return fromSlug||"Empresa";
}
function nameExposesEmail(name:unknown):boolean{return /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(String(name??""));}

Deno.serve(async req => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (req.method !== "POST") return json(405, { success: false, error: "Method not allowed" }, origin);
  const secret = Deno.env.get("EMBED_SHARED_SECRET");
  if (!secret) return json(500, { success: false, error: "EMBED_SHARED_SECRET não configurado" }, origin);
  const auth = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const verified = await verify(auth, secret);
  if (!verified.ok) return json(401, { success: false, error: verified.reason }, origin);

  let body: any;
  try { body = await req.json(); } catch { return json(400, { success: false, error: "JSON inválido" }, origin); }
  const email = String(body.email ?? "").trim().toLowerCase();
  const slug = cleanSlug(body.slug);
  const password = body.password;
  const passwordHash = typeof body.password_hash === "string" ? body.password_hash : null;
  const source = String(body.embed_source || "booking").trim().toLowerCase();
  const isBooking = source === "booking";
  if (!email || !slug) return json(400, { success: false, error: "email e slug são obrigatórios" }, origin);
  if (isBooking && !body.company_id) return json(400, { success: false, error: "company_id é obrigatório para Booking" }, origin);
  if (password !== undefined && (typeof password !== "string" || password.length < 6)) return json(400, { success: false, error: "Senha inválida" }, origin);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return json(500, { success: false, error: "Configuração Supabase incompleta" }, origin);
  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  let userId: string | null = null;
  const { data: profile, error: profileLookupError } = await admin.from("profiles").select("id").ilike("email", email).maybeSingle();
  if (profileLookupError) return json(500, { success: false, error: "Falha ao consultar perfil", details: profileLookupError.message }, origin);
  userId = profile?.id ?? null;

  if (!userId) {
    const { data: users, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (error) return json(500, { success: false, error: "Falha ao consultar Auth", details: error.message }, origin);
    userId = users.users.find(u => u.email?.toLowerCase() === email)?.id ?? null;
  }

  if (!userId) {
    // A identidade global do Auth guarda somente o perfil/e-mail.
    // A senha empresarial é gravada separadamente por workspace.
    const { data, error } = await admin.auth.admin.createUser({
      email, email_confirm: true,
      user_metadata: { full_name: body.display_name, display_name: body.display_name, slug },
    });
    if (error || !data.user) return json(500, { success: false, error: error?.message || "Falha ao criar usuário" }, origin);
    userId = data.user.id;
  }

  // Atualiza apenas dados pessoais; empresa/workspace é uma relação N:N e não
  // pode ser gravada em campos globais do perfil.
  const profileData: Record<string, unknown> = { display_name: body.display_name || undefined };
  const { error: profileUpdateError } = await admin.from("profiles").update(profileData).eq("id", userId);
  if (profileUpdateError) return json(500, { success: false, error: "Falha ao atualizar perfil", details: profileUpdateError.message }, origin);

  let workspaceId: string | null = null;
  if (isBooking) {
    const companyId = String(body.company_id);
    const { data: mapping, error } = await admin.from("booking_workspace_links").select("workspace_id")
      .eq("source", source).eq("external_company_id", companyId).maybeSingle();
    if (error) return json(500, { success: false, error: "Falha ao consultar vínculo da empresa", details: error.message }, origin);
    workspaceId = mapping?.workspace_id ?? null;

    if (!workspaceId) {
      const { data: bySlug, error: slugError } = await admin.from("workspaces").select("id").eq("slug", slug).maybeSingle();
      if (slugError) return json(500, { success: false, error: "Falha ao consultar workspace", details: slugError.message }, origin);
      if (bySlug?.id) workspaceId = bySlug.id;
      else {
        const { data: created, error: createError } = await admin.from("workspaces")
          .insert({ name: publicWorkspaceName(body, slug), slug, owner_id: userId }).select("id").single();
        if (createError || !created) return json(500, { success: false, error: "Falha ao criar workspace", details: createError?.message }, origin);
        workspaceId = created.id;
      }
      const { error: insertMappingError } = await admin.from("booking_workspace_links")
        .insert({ source, external_company_id: companyId, workspace_id: workspaceId });
      if (insertMappingError) {
        const { data: concurrent } = await admin.from("booking_workspace_links").select("workspace_id")
          .eq("source", source).eq("external_company_id", companyId).maybeSingle();
        if (!concurrent?.workspace_id) return json(500, { success: false, error: "Falha ao persistir vínculo Booking/Flow", details: insertMappingError.message }, origin);
        workspaceId = concurrent.workspace_id;
      }
    }
    const metadata: Record<string, unknown> = { synced_at: new Date().toISOString() };
    if (body.embed_plan_tier) metadata.plan_tier = body.embed_plan_tier;
    if (body.limits !== undefined) metadata.limits = body.limits;
    // Dados da empresa vindos do Booking (fonte da verdade; Flow só exibe).
    const companyFields: Record<string, unknown> = {
      company_name: publicWorkspaceName(body, slug),
      company_cnpj: body.company_cnpj || body.cnpj,
      company_email: body.company_email,
      company_phone: body.company_phone || body.phone,
      company_address: body.company_address || body.address,
      company_sector: body.company_sector || body.sector,
      company_website: body.company_website || body.website,
      company_logo_url: body.company_logo_url || body.logo_url,
      timezone: body.timezone || "America/Sao_Paulo",
      language: body.language || "pt-BR",
    };
    for (const [k, v] of Object.entries(companyFields)) if (v !== undefined && v !== null && v !== "") metadata[k] = v;
    const { error: syncError } = await admin.from("booking_workspace_links").update(metadata)
      .eq("source", source).eq("external_company_id", companyId);
    if (syncError) return json(500, { success: false, error: "Falha ao sincronizar plano", details: syncError.message }, origin);
  } else {
    const { data: existing } = await admin.from("workspaces").select("id").eq("slug", slug).maybeSingle();
    workspaceId = existing?.id ?? null;
    if (!workspaceId) {
      const { data: created, error } = await admin.from("workspaces")
        .insert({ name: publicWorkspaceName(body, slug), slug, owner_id: userId }).select("id").single();
      if (error || !created) return json(500, { success: false, error: "Falha ao criar workspace standalone", details: error?.message }, origin);
      workspaceId = created.id;
    }
  }
  if (!workspaceId) return json(500, { success: false, error: "Workspace não resolvido" }, origin);
  // Workspace provisionado leva o nome da empresa do Booking (nunca e-mail);
  // corrige também o existente que nasceu como "<email> Workspace".
  {
    const desiredName = publicWorkspaceName(body, slug);
    const { data: currentWs } = await admin.from("workspaces").select("name").eq("id", workspaceId).maybeSingle();
    if (currentWs && (isBooking ? currentWs.name !== desiredName : nameExposesEmail(currentWs.name))) {
      await admin.from("workspaces").update({ name: desiredName }).eq("id", workspaceId);
    }
  }

  // Senha contextual por empresa/workspace; nunca gravar ou atualizar senha no Auth.
  if (password || passwordHash) {
    const rpcName = password ? "set_flow_workspace_credential" : "set_flow_workspace_credential_hash";
    const rpcArgs = password
      ? { p_workspace_id: workspaceId, p_user_id: userId, p_email: email, p_password: password }
      : { p_workspace_id: workspaceId, p_user_id: userId, p_email: email, p_password_hash: passwordHash };
    const { data: credentialResult, error: credentialError } = await admin.rpc(rpcName, rpcArgs);
    if (credentialError || !credentialResult?.success) {
      return json(500, { success: false, error: credentialResult?.error || "Falha ao salvar credencial contextual", details: credentialError?.message }, origin);
    }
  }

  const requestedDomainType = String(body.domain_type || (isBooking ? "platform" : "standalone")).trim().toLowerCase();
  const requestedHost = String(body.access_host || "").trim().toLowerCase().replace(/\.$/, "");
  const isCustomDomain = requestedDomainType === "custom";

  // Booking is the source of truth for the public subdomain. Never silently
  // derive a tenant hostname from its internal random slug.
  if (isBooking && !requestedHost) {
    return json(400, { success: false, error: "Booking não enviou access_host para esta empresa; provisionamento interrompido para evitar hostname incorreto." }, origin);
  }

  let accessHost = requestedHost;
  if (!isBooking && !accessHost) accessHost = `flow-${slug}.zailom.com`;

  let validHost = false;
  try {
    const parsedHost = new URL("https://" + accessHost);
    validHost = parsedHost.hostname === accessHost && !accessHost.includes("/") && !accessHost.includes(":");
    if (!isCustomDomain) validHost = validHost && /^flow-[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.zailom\.com$/.test(accessHost);
  } catch { validHost = false; }
  if (!validHost) return json(400, { success: false, error: "Domínio de acesso do Flow inválido." }, origin);

  if (!isCustomDomain) {
    try {
      await ensureFlowDnsRecord(accessHost);
    } catch (error) {
      return json(502, { success: false, error: "Não foi possível configurar o subdomínio do Flow no Cloudflare.", details: error instanceof Error ? error.message : String(error) }, origin);
    }
  }

  const domainRecord = {
    workspace_id: workspaceId, source: isBooking ? "booking" : "standalone",
    external_company_id: isBooking ? String(body.company_id) : null,
    hostname: accessHost, domain_type: requestedDomainType,
    is_primary: true, is_verified: !isCustomDomain,
    updated_at: new Date().toISOString(),
  };
  const domainWrite = isBooking
    ? await admin.from("flow_workspace_domains").upsert(domainRecord, { onConflict: "source,external_company_id" })
    : await admin.from("flow_workspace_domains").upsert(domainRecord, { onConflict: "hostname" });
  if (domainWrite.error) {
    return json(409, { success: false, error: "Este domínio já está vinculado a outro workspace ou não pôde ser registrado.", details: domainWrite.error.message }, origin);
  }

  const { data: existingMember } = await admin.from("workspace_members")
    .select("source,local_role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  const wasLocal = existingMember?.source === "flow" || existingMember?.source === "both";
  const { error: memberError } = await admin.from("workspace_members")
    .upsert({
      workspace_id: workspaceId, user_id: userId, role: "owner",
      source: isBooking ? (wasLocal ? "both" : "booking") : (existingMember?.source === "booking" || existingMember?.source === "both" ? "both" : "flow"),
      local_role: existingMember?.local_role ?? null,
      external_company_id: isBooking ? String(body.company_id) : null,
      external_employee_id: isBooking ? String(body.employee_id || body.owner_employee_id || `owner:${body.company_id}`) : null,
      revoked_at: null,
    }, { onConflict: "workspace_id,user_id" });
  if (memberError) return json(500, { success: false, error: "Falha ao associar usuário ao workspace", details: memberError.message }, origin);

  // Chave da Public API do Flow (flow-api): SOMENTE flow_api_keys, no formato
  // zf_live_<64 hex>, criada pela RPC create_flow_api_key (o plaintext volta
  // uma única vez e nunca é gravado; no banco fica só o SHA-256). A tabela
  // legada api_keys (tmk_) NÃO é mais usada aqui: a flow-api a rejeita.
  //
  // Rotação a cada (re)provisionamento, nesta ordem para nunca deixar o
  // workspace sem chave válida nem revogar chave manual:
  //   1. fotografa as chaves automáticas ativas anteriores (mesmo workspace
  //      E mesmo nome automático);
  //   2. cria a chave nova via RPC e valida o formato — se falhar, nada é
  //      revogado e a chave anterior continua valendo;
  //   3. só então revoga as anteriores da foto (nunca chaves com outro nome,
  //      criadas manualmente na UI). Se a revogação falhar, revoga a nova
  //      como compensação e devolve erro, mantendo a anterior válida.
  const AUTO_KEY_NAME = "Zailom Booking Auto-Provisioned";
  const AUTO_KEY_SCOPES = ["workspace:read", "instances:read", "bots:read", "messages:send", "members:sync"];

  const { data: previousKeys, error: previousKeysError } = await admin
    .from("flow_api_keys").select("id")
    .eq("workspace_id", workspaceId).eq("name", AUTO_KEY_NAME).is("revoked_at", null);
  if (previousKeysError) {
    return json(500, { success: false, error: "Falha ao consultar chaves automáticas anteriores do Flow (migration flow_api_keys aplicada?)", details: previousKeysError.message }, origin);
  }
  const previousKeyIds = (previousKeys ?? []).map((row: { id: string }) => row.id);

  const { data: createdKey, error: createKeyError } = await admin.rpc("create_flow_api_key", {
    _workspace_id: workspaceId,
    _name: AUTO_KEY_NAME,
    _scopes: AUTO_KEY_SCOPES,
    _expires_at: null,
  });
  if (createKeyError) {
    return json(500, { success: false, error: "Falha ao criar chave da API do Flow via create_flow_api_key (migration aplicada e service_role liberado?)", details: createKeyError.message }, origin);
  }
  const createdKeyRow = Array.isArray(createdKey) ? createdKey[0] : createdKey;
  const apiKey = createdKeyRow?.plaintext ?? createdKeyRow?.plaintext_key;
  if (!createdKeyRow?.id || typeof apiKey !== "string" || !/^zf_live_[a-f0-9]{64}$/.test(apiKey)) {
    // Não revoga a anterior: o Booking continua com a chave que já tinha.
    return json(500, { success: false, error: "create_flow_api_key não devolveu uma chave zf_live_ válida; chave anterior mantida" }, origin);
  }
  const apiKeyScopes: string[] = Array.isArray(createdKeyRow.scopes) && createdKeyRow.scopes.length
    ? createdKeyRow.scopes
    : AUTO_KEY_SCOPES;

  if (previousKeyIds.length) {
    const revokedAt = new Date().toISOString();
    const { error: revokeError } = await admin.from("flow_api_keys")
      .update({ revoked_at: revokedAt, updated_at: revokedAt })
      .eq("workspace_id", workspaceId).eq("name", AUTO_KEY_NAME)
      .in("id", previousKeyIds).is("revoked_at", null);
    if (revokeError) {
      // Compensação: sem revogar as anteriores, a nova não pode ser entregue
      // (duas automáticas válidas). Revoga a nova e mantém as anteriores.
      const { error: compensateError } = await admin.from("flow_api_keys")
        .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", createdKeyRow.id).eq("workspace_id", workspaceId).is("revoked_at", null);
      return json(500, {
        success: false,
        error: "Falha ao revogar a chave automática anterior do Flow; rotação abortada e chave anterior mantida",
        details: compensateError
          ? `${revokeError.message} | compensação também falhou: ${compensateError.message}`
          : revokeError.message,
      }, origin);
    }
    // Auditoria best-effort: a rotação já vale; falhar aqui não pode impedir
    // a entrega da chave nova (a anterior já foi revogada).
    const { error: auditError } = await admin.from("flow_api_key_audit").insert(
      previousKeyIds.map((keyId: string) => ({
        key_id: keyId,
        workspace_id: workspaceId,
        event: "revoked",
        metadata: { reason: "auto_provision_rotation", replaced_by: createdKeyRow.id, name: AUTO_KEY_NAME },
      })),
    );
    if (auditError) console.error("flow_api_key_audit (rotação) falhou:", auditError.message);
  }
  // Contrato wa: Booking pode enviar wa_tenant_id (tenant dele no wa-service);
// persistimos para o Flow usar/devolver o mesmo tenant. Sem ele, o tenant é
  // determinístico: product=booking, product_tenant_id=company_id (criado/
  // resolvido pelo servidor Flow no primeiro uso de WhatsApp).
  let waTenantId: string | null = null;
  {
    const { data: wsWa } = await admin.from("workspaces")
      .select("wa_service_tenant_id").eq("id", workspaceId).maybeSingle();
    waTenantId = wsWa?.wa_service_tenant_id ?? null;
    const incomingWaTenant = typeof body.wa_tenant_id === "string" && body.wa_tenant_id.trim()
      ? body.wa_tenant_id.trim() : null;
    if (incomingWaTenant && incomingWaTenant !== waTenantId) {
      await admin.from("workspaces")
        .update({ wa_service_tenant_id: incomingWaTenant, wa_service_api_key: null })
        .eq("id", workspaceId);
      waTenantId = incomingWaTenant;
    }
  }
  // Base pública da flow-api para o consumidor (Booking) não precisar adivinhar:
  // FLOW_API_BASE_URL nos secrets, senão a própria function deste projeto.
  const flowApiBaseUrl = (Deno.env.get("FLOW_API_BASE_URL") || `${supabaseUrl.replace(/\/$/, "")}/functions/v1/flow-api`).replace(/\/$/, "");
  return json(200, {
    success: true, workspace_id: workspaceId, flow_workspace_id: workspaceId,
    // Plaintext zf_live_...: entregue uma única vez, a cada provisionamento
    // (rotação). O Booking deve sobrescrever a chave guardada com esta.
    api_key: apiKey,
    api_key_id: createdKeyRow.id,
    api_key_prefix: createdKeyRow.key_prefix ?? null,
    api_key_last_four: createdKeyRow.key_last_four ?? null,
    api_key_scopes: apiKeyScopes,
    scopes: apiKeyScopes,
    flow_api_base_url: flowApiBaseUrl,
    api_base_url: flowApiBaseUrl,
    user_id: userId,
    wa_tenant_id: waTenantId,
    wa_product: isBooking ? "booking" : "flow",
    wa_product_tenant_id: isBooking ? String(body.company_id) : workspaceId,
    booking_company_id: isBooking ? String(body.company_id) : null,
  }, origin);
});
