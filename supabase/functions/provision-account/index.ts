// Zailom Flow — provision-account (verify_jwt=false; autenticação pelo
// EMBED_SHARED_SECRET assinado pelo Booking).
//
// Contrato atual do Booking:
//   { company_id, access_host?, email: null, owner: null,
//     workspace: { nome|name, slug, logo|logo_url, timezone, locale|language },
//     members: [{ employee_id, email, display_name?, role, status }],
//     rotate_api_key: true, company_*? }
// - Sem email/owner (e sem membro owner ativo): cria/reaproveita o workspace
//   AGUARDANDO PROPRIETÁRIO (owner_id null, nenhum membro humano inventado)
//   e devolve a chave zf_live_ para o Booking sincronizar depois.
// - Com owner/members: sincroniza igual a docs/MEMBERS_SYNC.md (idempotente
//   por company_id+employee_id; ausente, inactive ou pending_access não tem
//   acesso — pending_access fica registrado revogado, inactive/ausente é
//   removido junto da credencial contextual).
// - rotate_api_key=true (reprovisionar): emite chave nova e revoga a
//   automática anterior. Ausente = legado (rotaciona, como sempre foi).
//   false explícito com chave automática ativa: mantém a atual e devolve
//   api_key=null (plaintext não é recuperável; só o hash fica no banco).
// - Chamadas antigas com email (standalone/legado) seguem funcionando:
//   email vira o owner, sem revogar membros que não foram listados.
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
function text(...values: unknown[]): string {
  for (const v of values) if (typeof v === "string" && v.trim()) return v.trim();
  return "";
}
function nameExposesEmail(name: unknown): boolean {
  return /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(String(name ?? ""));
}
function publicWorkspaceName(body: any, ws: any, slug: string): string {
  const raw = text(ws?.nome, ws?.name, body?.company_name, body?.workspace_name, body?.display_name, body?.company?.name, body?.company?.nome);
  const cleaned = raw.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "").replace(/\s+/g, " ").trim();
  if (cleaned) return cleaned;
  const fromSlug = slug.replace(/^flow-/, "").split("-").filter(Boolean)
    .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return fromSlug || "Empresa";
}
const ROLES = ["owner", "admin", "editor", "viewer"];
const INACTIVE = ["inactive", "inativo", "desligado", "revoked", "disabled", "removed"];
type MemberInput = {
  employee_id: string; email: string; display_name: string; role: string;
  state: "active" | "pending_access" | "inactive";
  password?: string; password_hash?: string;
};
function memberState(m: any): MemberInput["state"] {
  const status = text(m?.status, m?.access_status, m?.state).toLowerCase();
  if (INACTIVE.includes(status)) return "inactive";
  if (["pending_access", "pending", "pendente"].includes(status) || m?.pending_access === true) return "pending_access";
  if (m?.active === false) return "inactive";
  return "active";
}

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
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { success: false, error: "JSON inválido" }, origin);
  }
  const ws = (body.workspace && typeof body.workspace === "object") ? body.workspace : {};
  const company = (body.company && typeof body.company === "object") ? body.company : {};
  const ownerObj = (body.owner && typeof body.owner === "object") ? body.owner : null;
  const source = text(body.embed_source, body.source, "booking").toLowerCase();
  const isBooking = source === "booking" || !!body.company_id;
  const companyId = body.company_id != null && String(body.company_id).trim() ? String(body.company_id).trim() : null;
  const slug = cleanSlug(body.slug || ws.slug);
  const timezone = text(ws.timezone, body.timezone, "America/Sao_Paulo");
  const locale = text(ws.locale, ws.language, body.locale, body.language, "pt-BR");
  const logoUrl = text(ws.logo, ws.logo_url, body.company_logo_url, body.logo_url, company.logo_url, company.logo) || null;
  const workspaceName = publicWorkspaceName(body, ws, slug);

  if (!slug) return json(400, { success: false, error: "slug é obrigatório (slug ou workspace.slug)" }, origin);
  if (isBooking && !companyId) return json(400, { success: false, error: "company_id é obrigatório para Booking" }, origin);
  if (body.members !== undefined && body.members !== null && !Array.isArray(body.members)) {
    return json(400, { success: false, error: "members deve ser uma lista" }, origin);
  }

  // ---- Normaliza owner/members (contrato novo + legado com email) ----
  const membersProvided = Array.isArray(body.members);
  const byEmployee = new Map<string, MemberInput>();
  const addMember = (raw: any, forceRole?: string) => {
    const employeeId = text(raw?.employee_id, raw?.id, raw?.external_employee_id) ||
      (isBooking && companyId ? `owner:${companyId}` : "");
    const role = (forceRole || text(raw?.role, "viewer")).toLowerCase();
    const state = memberState(raw);
    const email = text(raw?.email).toLowerCase();
    if (!employeeId) throw new Error("Membro sem employee_id");
    if (!ROLES.includes(role)) throw new Error(`Papel inválido para o membro ${employeeId}: ${role}`);
    if (state !== "inactive" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new Error(`Membro ${employeeId} sem e-mail válido`);
    }
    if (raw?.password !== undefined && (typeof raw.password !== "string" || raw.password.length < 6)) {
      throw new Error(`Senha inválida para o membro ${employeeId}`);
    }
    // Última ocorrência vence (idempotente mesmo com duplicado na lista).
    byEmployee.set(employeeId, {
      employee_id: employeeId, email, role, state,
      display_name: text(raw?.display_name, raw?.name, raw?.nome),
      password: typeof raw?.password === "string" ? raw.password : undefined,
      password_hash: typeof raw?.password_hash === "string" ? raw.password_hash : undefined,
    });
  };
  try {
    if (membersProvided) for (const m of body.members) addMember(m);
    if (ownerObj) {
      const ownerEmployeeId = text(ownerObj.employee_id, ownerObj.id, ownerObj.external_employee_id);
      const existing = (ownerEmployeeId ? byEmployee.get(ownerEmployeeId) : undefined) ??
        [...byEmployee.values()].find(m => m.email && m.email === text(ownerObj.email).toLowerCase()) ??
        [...byEmployee.values()].find(m => m.role === "owner");
      // Owner explícito entra/atualiza como owner; não rebaixa quem já veio
      // na lista com estado definido (ex.: pending_access continua pendente
      // se o objeto owner não trouxer status próprio).
      addMember({
        ...existing, ...ownerObj,
        employee_id: ownerEmployeeId || existing?.employee_id,
        status: ownerObj.status ?? ownerObj.access_status ?? existing?.state,
        email: text(ownerObj.email, existing?.email),
        display_name: text(ownerObj.display_name, ownerObj.name, ownerObj.nome, existing?.display_name),
      }, "owner");
    } else if (text(body.email)) {
      // Legado: email no topo é o proprietário. Se a lista de membros já
      // traz esse e-mail, só garante o papel owner nela.
      const email = text(body.email).toLowerCase();
      const listed = [...byEmployee.values()].find(m => m.email === email);
      addMember({
        employee_id: text(body.employee_id, body.owner_employee_id, listed?.employee_id),
        email, display_name: text(body.display_name, listed?.display_name),
        status: listed?.state ?? "active",
        password: body.password, password_hash: body.password_hash,
      }, "owner");
    } else if (body.password !== undefined || body.password_hash !== undefined) {
      return json(400, { success: false, error: "password sem email/owner não tem a quem pertencer" }, origin);
    }
  } catch (e) {
    return json(400, { success: false, error: e instanceof Error ? e.message : "Membro inválido" }, origin);
  }
  const members = [...byEmployee.values()];
  const activeOwner = members.find(m => m.role === "owner" && m.state === "active") ?? null;
  // Sync completo (revoga ausentes) só quando a lista veio ou quando o
  // Booking declarou explicitamente que não há proprietário. Chamada legada
  // só com email nunca apaga membros sincronizados antes.
  const explicitNoOwner = ("owner" in body && !ownerObj) || ("email" in body && !text(body.email));
  const fullSync = isBooking && (membersProvided || explicitNoOwner);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return json(500, { success: false, error: "Configuração Supabase incompleta" }, origin);
  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  // ---- Resolve/cria o workspace (sem inventar usuário) ----
  let workspaceId: string | null = null;
  if (isBooking) {
    const { data: mapping, error } = await admin.from("booking_workspace_links").select("workspace_id")
      .eq("source", "booking").eq("external_company_id", companyId).maybeSingle();
    if (error) return json(500, { success: false, error: "Falha ao consultar vínculo da empresa", details: error.message }, origin);
    workspaceId = mapping?.workspace_id ?? null;
    if (!workspaceId) {
      const { data: bySlug, error: slugError } = await admin.from("workspaces").select("id").eq("slug", slug).maybeSingle();
      if (slugError) return json(500, { success: false, error: "Falha ao consultar workspace", details: slugError.message }, origin);
      if (bySlug?.id) {
        // Slug já usado por OUTRA empresa não pode ser reaproveitado.
        const { data: otherLink } = await admin.from("booking_workspace_links").select("external_company_id")
          .eq("source", "booking").eq("workspace_id", bySlug.id).maybeSingle();
        if (otherLink && String(otherLink.external_company_id) !== companyId) {
          return json(409, { success: false, error: "Este slug já está vinculado a outra empresa no Flow." }, origin);
        }
        workspaceId = bySlug.id;
      } else {
        const { data: created, error: createError } = await admin.from("workspaces")
          .insert({ name: workspaceName, slug, owner_id: null }).select("id").single();
        if (createError || !created) {
          return json(500, { success: false, error: "Falha ao criar workspace (owner_id aceita null? aplique a migration de provisionamento sem proprietário)", details: createError?.message }, origin);
        }
        workspaceId = created.id;
      }
      const { error: insertMappingError } = await admin.from("booking_workspace_links")
        .insert({ source: "booking", external_company_id: companyId, workspace_id: workspaceId });
      if (insertMappingError) {
        const { data: concurrent } = await admin.from("booking_workspace_links").select("workspace_id")
          .eq("source", "booking").eq("external_company_id", companyId).maybeSingle();
        if (!concurrent?.workspace_id) return json(500, { success: false, error: "Falha ao persistir vínculo Booking/Flow", details: insertMappingError.message }, origin);
        workspaceId = concurrent.workspace_id;
      }
    }
    // Dados da empresa vindos do Booking (fonte da verdade; Flow só exibe).
    const metadata: Record<string, unknown> = { synced_at: new Date().toISOString(), timezone, language: locale };
    if (body.embed_plan_tier) metadata.plan_tier = body.embed_plan_tier;
    if (body.limits !== undefined) metadata.limits = body.limits;
    const companyFields: Record<string, unknown> = {
      company_name: text(body.company_name, company.name, company.nome, ws.nome, ws.name, body.workspace_name) || undefined,
      company_cnpj: text(body.company_cnpj, body.cnpj, company.cnpj) || undefined,
      company_email: text(body.company_email, company.email) || undefined,
      company_phone: text(body.company_phone, body.phone, company.phone) || undefined,
      company_address: text(body.company_address, body.address, company.address) || undefined,
      company_sector: text(body.company_sector, body.sector, company.sector) || undefined,
      company_website: text(body.company_website, body.website, company.website) || undefined,
      company_logo_url: logoUrl || undefined,
    };
    for (const [k, v] of Object.entries(companyFields)) if (v !== undefined && v !== null && v !== "") metadata[k] = v;
    const { error: syncError } = await admin.from("booking_workspace_links").update(metadata)
      .eq("source", "booking").eq("external_company_id", companyId);
    if (syncError) return json(500, { success: false, error: "Falha ao sincronizar dados da empresa", details: syncError.message }, origin);
  } else {
    const { data: existing } = await admin.from("workspaces").select("id").eq("slug", slug).maybeSingle();
    workspaceId = existing?.id ?? null;
    if (!workspaceId) {
      const { data: created, error } = await admin.from("workspaces")
        .insert({ name: workspaceName, slug, owner_id: null }).select("id").single();
      if (error || !created) {
        return json(500, { success: false, error: "Falha ao criar workspace standalone (owner_id aceita null? aplique a migration de provisionamento sem proprietário)", details: error?.message }, origin);
      }
      workspaceId = created.id;
    }
  }
  if (!workspaceId) return json(500, { success: false, error: "Workspace não resolvido" }, origin);

  // Nome/timezone/locale do workspace acompanham o Booking; nome antigo que
  // expõe e-mail é corrigido. Colunas timezone/language vêm da migration de
  // configurações — se ainda não aplicadas, não derruba o provisionamento.
  {
    const { data: currentWs } = await admin.from("workspaces").select("name").eq("id", workspaceId).maybeSingle();
    const patch: Record<string, unknown> = { timezone, language: locale };
    if (text(ws.nome, ws.name, body.company_name, body.workspace_name) || (currentWs && nameExposesEmail(currentWs.name))) {
      patch.name = workspaceName;
    }
    const { error: wsError } = await admin.from("workspaces").update(patch).eq("id", workspaceId);
    if (wsError && patch.name) {
      await admin.from("workspaces").update({ name: patch.name }).eq("id", workspaceId);
    }
  }

  // ---- Domínio de acesso ----
  const requestedDomainType = text(body.domain_type, isBooking ? "platform" : "standalone").toLowerCase();
  const isCustomDomain = requestedDomainType === "custom";
  let accessHost = text(body.access_host).toLowerCase().replace(/\.$/, "");
  if (!accessHost && text(ws.slug)) {
    // Contrato novo: o slug público vem em workspace.slug.
    accessHost = `flow-${cleanSlug(ws.slug).replace(/^flow-/, "")}.zailom.com`;
  }
  if (!accessHost && !isBooking) accessHost = `flow-${slug}.zailom.com`;
  if (isBooking && !accessHost) {
    return json(400, { success: false, error: "Booking não enviou access_host nem workspace.slug; provisionamento interrompido para evitar hostname incorreto." }, origin);
  }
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
    external_company_id: isBooking ? companyId : null,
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

  // ---- Membros: cria/reaproveita usuário só para quem veio na lista ----
  let authUsersCache: any[] | null = null;
  const resolveUser = async (m: MemberInput): Promise<string> => {
    const escaped = m.email.replace(/[%_\\]/g, "\\$&");
    const { data: profile, error: profileError } = await admin.from("profiles").select("id").ilike("email", escaped).maybeSingle();
    if (profileError) throw new Error(`Falha ao consultar perfil: ${profileError.message}`);
    if (profile?.id) return profile.id;
    if (!authUsersCache) {
      const { data: users, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (error) throw new Error(`Falha ao consultar Auth: ${error.message}`);
      authUsersCache = users.users;
    }
    const found = authUsersCache.find(u => u.email?.toLowerCase() === m.email);
    if (found) return found.id;
    const { data, error } = await admin.auth.admin.createUser({
      email: m.email, email_confirm: true,
      user_metadata: { full_name: m.display_name || undefined, display_name: m.display_name || undefined, slug },
    });
    if (error || !data.user) throw new Error(error?.message || "Falha ao criar usuário do membro");
    authUsersCache.push(data.user);
    return data.user.id;
  };

  const results: any[] = [];
  const knownEmployeeIds = new Set<string>();
  let ownerUserId: string | null = null;
  try {
    for (const m of members) {
      knownEmployeeIds.add(m.employee_id);
      if (m.state === "inactive") {
        results.push({ employee_id: m.employee_id, role: m.role, status: "revoked" });
        continue;
      }
      const userId = await resolveUser(m);
      if (m.display_name && !nameExposesEmail(m.display_name)) {
        await admin.from("profiles").update({ display_name: m.display_name }).eq("id", userId);
      }
      const now = new Date().toISOString();
      const { error: memberError } = await admin.from("workspace_members").upsert({
        workspace_id: workspaceId, user_id: userId, role: m.role,
        source: isBooking ? "booking" : "flow",
        external_company_id: isBooking ? companyId : null,
        external_employee_id: isBooking ? m.employee_id : null,
        // pending_access: registrado, mas sem acesso até vir active.
        revoked_at: m.state === "pending_access" ? now : null,
        updated_at: now,
      }, { onConflict: "workspace_id,user_id" });
      if (memberError) throw new Error(`Falha ao sincronizar membro ${m.employee_id}: ${memberError.message}`);
      if (m.state === "pending_access") {
        await admin.from("flow_workspace_credentials").delete()
          .eq("workspace_id", workspaceId).eq("user_id", userId);
      } else if (m.password || m.password_hash) {
        // Senha contextual por workspace; nunca no Auth global.
        const rpcName = m.password ? "set_flow_workspace_credential" : "set_flow_workspace_credential_hash";
        const rpcArgs = m.password
          ? { p_workspace_id: workspaceId, p_user_id: userId, p_email: m.email, p_password: m.password }
          : { p_workspace_id: workspaceId, p_user_id: userId, p_email: m.email, p_password_hash: m.password_hash };
        const { data: credentialResult, error: credentialError } = await admin.rpc(rpcName, rpcArgs);
        if (credentialError || !credentialResult?.success) {
          throw new Error(credentialResult?.error || `Falha ao salvar credencial contextual: ${credentialError?.message ?? ""}`);
        }
      }
      if (m.role === "owner" && m.state === "active" && !ownerUserId) ownerUserId = userId;
      results.push({ employee_id: m.employee_id, user_id: userId, role: m.role, status: m.state });
    }
  } catch (e) {
    return json(500, { success: false, error: e instanceof Error ? e.message : "Falha ao sincronizar membros" }, origin);
  }

  // Revoga sincronizados ausentes/inativos (nunca membro manual/standalone).
  let revoked = 0;
  if (fullSync) {
    const { data: synced, error: syncedError } = await admin.from("workspace_members")
      .select("user_id,external_employee_id")
      .eq("workspace_id", workspaceId).eq("source", "booking").eq("external_company_id", companyId);
    if (syncedError) return json(500, { success: false, error: "Falha ao consultar membros sincronizados", details: syncedError.message }, origin);
    const activeOrPending = new Set(members.filter(m => m.state !== "inactive").map(m => m.employee_id));
    for (const row of synced ?? []) {
      if (row.external_employee_id && activeOrPending.has(String(row.external_employee_id))) continue;
      await admin.from("flow_workspace_credentials").delete()
        .eq("workspace_id", workspaceId).eq("user_id", row.user_id);
      const { error: delErr } = await admin.from("workspace_members").delete()
        .eq("workspace_id", workspaceId).eq("user_id", row.user_id);
      if (!delErr) revoked++;
    }
  }

  // owner_id reflete o owner ativo sincronizado; sem ele, aguardando
  // proprietário (null) — mas chamada legada sem lista não derruba um
  // owner já existente se ninguém foi sincronizado agora.
  if (ownerUserId) {
    await admin.from("workspaces").update({ owner_id: ownerUserId }).eq("id", workspaceId);
  } else if (fullSync || members.length > 0) {
    const { data: remainingOwners } = await admin.from("workspace_members")
      .select("user_id").eq("workspace_id", workspaceId).eq("role", "owner").is("revoked_at", null);
    if (!remainingOwners?.length) {
      await admin.from("workspaces").update({ owner_id: null }).eq("id", workspaceId);
    } else {
      ownerUserId = remainingOwners[0].user_id;
    }
  } else {
    const { data: currentWs } = await admin.from("workspaces").select("owner_id").eq("id", workspaceId).maybeSingle();
    ownerUserId = currentWs?.owner_id ?? null;
  }
  const awaitingOwner = !ownerUserId;

  // ---- Chave da Public API (zf_live_, só hash no banco) ----
  const AUTO_KEY_NAME = "Zailom Booking Auto-Provisioned";
  const AUTO_KEY_SCOPES = ["workspace:read", "instances:read", "bots:read", "messages:send", "members:sync"];
  const rotate = body.rotate_api_key !== false;
  const { data: previousKeys, error: previousKeysError } = await admin
    .from("flow_api_keys").select("id,key_prefix,key_last_four,scopes")
    .eq("workspace_id", workspaceId).eq("name", AUTO_KEY_NAME).is("revoked_at", null);
  if (previousKeysError) {
    return json(500, { success: false, error: "Falha ao consultar chaves automáticas anteriores do Flow (migration flow_api_keys aplicada?)", details: previousKeysError.message }, origin);
  }
  const previousKeyIds = (previousKeys ?? []).map((row: { id: string }) => row.id);

  let apiKey: string | null = null;
  let apiKeyId: string | null = previousKeys?.[0]?.id ?? null;
  let apiKeyPrefix: string | null = previousKeys?.[0]?.key_prefix ?? null;
  let apiKeyLastFour: string | null = previousKeys?.[0]?.key_last_four ?? null;
  let apiKeyScopes: string[] = Array.isArray(previousKeys?.[0]?.scopes) && previousKeys[0].scopes.length
    ? previousKeys[0].scopes : AUTO_KEY_SCOPES;
  let rotated = false;

  if (rotate || !previousKeyIds.length) {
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
    const plaintext = createdKeyRow?.plaintext ?? createdKeyRow?.plaintext_key;
    if (!createdKeyRow?.id || typeof plaintext !== "string" || !/^zf_live_[a-f0-9]{64}$/.test(plaintext)) {
      return json(500, { success: false, error: "create_flow_api_key não devolveu uma chave zf_live_ válida; chave anterior mantida" }, origin);
    }
    if (previousKeyIds.length) {
      const revokedAt = new Date().toISOString();
      const { error: revokeError } = await admin.from("flow_api_keys")
        .update({ revoked_at: revokedAt, updated_at: revokedAt })
        .eq("workspace_id", workspaceId).eq("name", AUTO_KEY_NAME)
        .in("id", previousKeyIds).is("revoked_at", null);
      if (revokeError) {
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
      rotated = true;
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
    apiKey = plaintext;
    apiKeyId = createdKeyRow.id;
    apiKeyPrefix = createdKeyRow.key_prefix ?? null;
    apiKeyLastFour = createdKeyRow.key_last_four ?? null;
    if (Array.isArray(createdKeyRow.scopes) && createdKeyRow.scopes.length) apiKeyScopes = createdKeyRow.scopes;
  }

  // Contrato wa: Booking pode enviar wa_tenant_id; sem ele, o tenant é
  // determinístico (product=booking, product_tenant_id=company_id).
  let waTenantId: string | null = null;
  {
    const { data: wsWa } = await admin.from("workspaces")
      .select("wa_service_tenant_id").eq("id", workspaceId).maybeSingle();
    waTenantId = wsWa?.wa_service_tenant_id ?? null;
    const incomingWaTenant = text(body.wa_tenant_id) || null;
    if (incomingWaTenant && incomingWaTenant !== waTenantId) {
      await admin.from("workspaces")
        .update({ wa_service_tenant_id: incomingWaTenant, wa_service_api_key: null })
        .eq("id", workspaceId);
      waTenantId = incomingWaTenant;
    }
  }
  const flowApiBaseUrl = (Deno.env.get("FLOW_API_BASE_URL") || `${supabaseUrl.replace(/\/$/, "")}/functions/v1/flow-api`).replace(/\/$/, "");
  return json(200, {
    success: true, workspace_id: workspaceId, flow_workspace_id: workspaceId,
    api_key: apiKey,
    api_key_id: apiKeyId,
    api_key_prefix: apiKeyPrefix,
    api_key_last_four: apiKeyLastFour,
    api_key_scopes: apiKeyScopes,
    scopes: apiKeyScopes,
    api_key_rotated: rotated,
    flow_api_base_url: flowApiBaseUrl,
    api_base_url: flowApiBaseUrl,
    // Sem proprietário ainda: user_id/owner_id null, nenhum membro inventado.
    user_id: ownerUserId,
    owner_id: ownerUserId,
    owner_status: awaitingOwner ? "awaiting_owner" : "active",
    awaiting_owner: awaitingOwner,
    workspace: { id: workspaceId, name: workspaceName, slug, logo_url: logoUrl, timezone, locale },
    access_host: accessHost,
    members: results,
    active: results.filter(r => r.status === "active").length,
    pending_access: results.filter(r => r.status === "pending_access").length,
    revoked,
    wa_tenant_id: waTenantId,
    wa_product: isBooking ? "booking" : "flow",
    wa_product_tenant_id: isBooking ? companyId : workspaceId,
    booking_company_id: isBooking ? companyId : null,
  }, origin);
});
