// Zailom Flow — Public API (inline para publicação pelo editor web do Supabase)
// Verify JWT: desativado; a autenticação é feita pela Flow API Key.
// Endpoints: health, workspace, instances, bots, bot run e sessions.
// A chave determina o workspace; workspace_id nunca é aceito do cliente.
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-flow-api-key, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

let cachedClient = null;
function getServiceClient() {
  if (cachedClient) return cachedClient;
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY não configurados");
  cachedClient = createClient(url, key, { auth: { persistSession: false } });
  return cachedClient;
}

function extractKey(req) {
  const auth = req.headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(zf_live_[a-f0-9]{64})$/.exec(auth.trim());
    if (match) return match[1];
  }
  const alt = req.headers.get("x-flow-api-key");
  if (alt && /^zf_live_[a-f0-9]{64}$/.test(alt.trim())) return alt.trim();
  return null;
}

function clientIp(req) {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip");
}

async function authenticateFlowRequest(req, opts = {}) {
  const supabase = getServiceClient();
  const ip = clientIp(req);
  const userAgent = req.headers.get("user-agent");
  const route = opts.route || new URL(req.url).pathname;
  const plaintext = extractKey(req);

  if (!plaintext) {
    return { error: { status: 401, body: { error: "Chave de API ausente ou mal formatada", code: "missing_key" } } };
  }

  const { data, error } = await supabase.rpc("validate_flow_api_key", { _plaintext: plaintext });
  if (error || !Array.isArray(data) || data.length === 0) {
    return { error: { status: 401, body: { error: "Falha ao validar a chave", code: "validation_error" } } };
  }

  const row = data[0];
  if (!row.is_valid) {
    await supabase.from("flow_api_key_audit").insert({
      key_id: row.key_id, workspace_id: row.workspace_id, event: "auth_failed",
      ip, user_agent: userAgent, route, metadata: { reason: row.reason },
    });
    return { error: { status: 401, body: { error: `Chave inválida (${row.reason})`, code: row.reason } } };
  }

  const scopes = row.scopes || [];
  if (opts.requireScope && !scopes.includes(opts.requireScope)) {
    await supabase.from("flow_api_key_audit").insert({
      key_id: row.key_id, workspace_id: row.workspace_id, event: "auth_failed",
      ip, user_agent: userAgent, route,
      metadata: { reason: "insufficient_scope", required: opts.requireScope, granted: scopes },
    });
    return { error: { status: 403, body: {
      error: `Chave sem escopo necessário: ${opts.requireScope}`, code: "insufficient_scope",
    } } };
  }

  await Promise.all([
    supabase.rpc("touch_flow_api_key", { _key_id: row.key_id, _ip: ip }),
    supabase.from("flow_api_key_audit").insert({
      key_id: row.key_id, workspace_id: row.workspace_id, event: "used",
      scope_used: opts.requireScope || "health", ip, user_agent: userAgent, route,
    }),
  ]);

  return { ctx: { keyId: row.key_id, workspaceId: row.workspace_id, scopes, ip, userAgent, supabase } };
}

function firstString(...values) {
  for (const v of values) if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}
function evolutionNameOf(src) {
  const s = src || {};
  return firstString(s.evolution_instance_name, s.evolutionInstanceName, s.instance?.evolution_instance_name,
    s.settings?.evolution_instance_name, s.settings?.evolutionInstanceName, s.metadata?.evolution_instance_name,
    s.instance_name, s.instanceName, s.instance?.instanceName, s.instance?.instance_name, s.name, s.instance?.name);
}
function waInstanceIdOf(src) {
  const s = src || {};
  const cand = firstString(s.wa_instance_id, s.waInstanceId, s.instance_uuid, s.instanceUuid,
    s.settings?.wa_instance_id, s.settings?.id, s.settings?.uuid, s.instance?.id, s.id, s.uuid);
  // Só devolve UUID do wa-service; id local do Flow não é wa_instance_id.
  return cand && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cand) ? cand : null;
}
function mapInstance(row, waCtx = {}) {
  const settings = row.settings || {};
  const evolution = evolutionNameOf(row);
  return {
    id: row.id ?? waInstanceIdOf(row),
    name: row.name ?? row.instance_name ?? evolution ?? null,
    instance_name: row.instance_name ?? evolution ?? null,
    evolution_instance_name: evolution,
    wa_instance_id: waInstanceIdOf(row),
    wa_tenant_id: waCtx.wa_tenant_id ?? null,
    wa_product: waCtx.wa_product ?? null,
    wa_product_tenant_id: waCtx.wa_product_tenant_id ?? null,
    booking_company_id: waCtx.booking_company_id ?? null,
    status: row.status ?? settings.status ?? settings.state ?? null,
    connection_state: settings.connection_state ?? settings.state ?? row.status ?? null,
    phone_number: settings.phone_number ?? settings.number ?? settings.wa_number ?? settings.owner ?? null,
    last_connected_at: settings.last_connected_at ?? settings.connected_at ?? settings.lastConnectedAt ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

// Contrato Booking<->Flow: workspace provisionado usa o MESMO tenant do
// Booking no wa-service (product=booking, product_tenant_id=company_id,
// vínculo em booking_workspace_links). GET /v1/instances lista o inventário
// desse tenant (inclui instâncias criadas no Booking, mesmo offline, sem
// filtro de status) mesclado com as linhas locais, sempre com
// wa_tenant_id/wa_instance_id/evolution_instance_name por instância.
async function resolveWaContext(supabase, workspaceId) {
  const [{ data: ws }, { data: link }] = await Promise.all([
    supabase.from("workspaces").select("id, slug, wa_service_tenant_id, wa_service_api_key").eq("id", workspaceId).maybeSingle(),
    supabase.from("booking_workspace_links").select("external_company_id").eq("source", "booking").eq("workspace_id", workspaceId).maybeSingle(),
  ]);
  const companyId = link?.external_company_id ? String(link.external_company_id) : null;
  return {
    ws,
    wa_tenant_id: ws?.wa_service_tenant_id ?? null,
    wa_api_key: ws?.wa_service_api_key ?? null,
    wa_product: companyId ? "booking" : "flow",
    wa_product_tenant_id: companyId || workspaceId,
    booking_company_id: companyId,
  };
}
async function fetchWaInventory(waCtx) {
  if (!waCtx.wa_api_key) return [];
  const base = (Deno.env.get("WA_SERVICE_URL") || "https://wa.zailom.com").replace(/\/$/, "");
  const res = await fetch(`${base}/v1/instances/all-instances`, {
    headers: { Authorization: `Bearer ${waCtx.wa_api_key}` },
  });
  if (!res.ok) throw new Error(`wa-service ${res.status}`);
  const payload = await res.json().catch(() => null);
  const arr = Array.isArray(payload) ? payload : payload?.data || payload?.instances || payload?.items || [];
  return Array.isArray(arr) ? arr : [];
}

function mapWorkspace(ws, ownerProfile) {
  const profile = ownerProfile || {};
  return {
    id: ws.id,
    name: ws.name ?? profile.full_name ?? profile.email ?? null,
    slug: ws.slug ?? profile.slug ?? null,
    email: profile.email ?? null,
    plan: profile.plan ?? "starter",
    status: profile.is_suspended ? "suspended" : "active",
    owner_id: ws.owner_id ?? null,
    embed: {
      source: profile.embed_source ?? null,
      company_id: profile.embed_company_id ?? null,
      plan_tier: profile.embed_plan_tier ?? null,
      plan_synced_at: profile.embed_plan_synced_at ?? null,
      is_embed: !!profile.embed_source,
    },
    created_at: ws.created_at,
    updated_at: ws.updated_at,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const vIdx = parts.indexOf("v1");
  const route = vIdx >= 0 ? parts.slice(vIdx + 1) : parts;

  try {
    // GET /v1/health — exige chave válida, sem scope específico.
    if (req.method === "GET" && route.length === 1 && route[0] === "health") {
      const auth = await authenticateFlowRequest(req, { requireScope: null, route: "/v1/health" });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { workspaceId, keyId, scopes } = auth.ctx;
      return jsonResponse({ ok: true, workspace_id: workspaceId, key_id: keyId, scopes, server_time: new Date().toISOString() });
    }

    // GET /v1/workspace
    if (req.method === "GET" && route.length === 1 && route[0] === "workspace") {
      const auth = await authenticateFlowRequest(req, { requireScope: "workspace:read", route: "/v1/workspace" });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId } = auth.ctx;
      const { data: ws, error: wsErr } = await supabase.from("workspaces")
        .select("id, name, slug, owner_id, created_at, updated_at")
        .eq("id", workspaceId).maybeSingle();
      if (wsErr) return jsonResponse({ error: wsErr.message }, 500);
      if (!ws) return jsonResponse({ error: "Workspace não encontrado" }, 404);

      let ownerProfile = null;
      if (ws.owner_id) {
        const { data: profile } = await supabase.from("profiles")
          .select("id, full_name, email, slug, plan, is_suspended, embed_source, embed_company_id, embed_plan_tier, embed_plan_synced_at")
          .eq("id", ws.owner_id).maybeSingle();
        ownerProfile = profile || null;
      }
      return jsonResponse({ data: mapWorkspace(ws, ownerProfile) });
    }

    // GET /v1/instances
    if (req.method === "GET" && route.length === 1 && route[0] === "instances") {
      const auth = await authenticateFlowRequest(req, { requireScope: "instances:read", route: "/v1/instances" });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId } = auth.ctx;
      const { data, error } = await supabase.from("whatsapp_connections")
        .select("id, instance_name, name, status, settings, created_at, updated_at")
        .eq("workspace_id", workspaceId).order("updated_at", { ascending: false }).limit(200);
      if (error) return jsonResponse({ error: error.message }, 500);
      const waCtx = await resolveWaContext(supabase, workspaceId);
      let remote = [];
      let remoteError = null;
      try { remote = await fetchWaInventory(waCtx); } catch (e) { remoteError = String(e?.message || e); }
      const byKey = new Map();
      for (const row of data || []) {
        const mapped = mapInstance(row, waCtx);
        byKey.set((mapped.evolution_instance_name || mapped.wa_instance_id || mapped.id || "").toLowerCase(), mapped);
      }
      // Inventário do tenant compartilhado: entra tudo, inclusive offline e
      // instância criada no Booking que ainda não tem linha local no Flow.
      for (const item of remote) {
        const mapped = mapInstance({ ...item, settings: item?.settings || item }, waCtx);
        const key = (mapped.evolution_instance_name || mapped.wa_instance_id || mapped.id || "").toLowerCase();
        if (!key) continue;
        const existing = byKey.get(key);
        byKey.set(key, existing ? { ...existing, ...mapped, id: existing.id } : mapped);
      }
      return jsonResponse({
        data: [...byKey.values()],
        wa_tenant_id: waCtx.wa_tenant_id,
        wa_product: waCtx.wa_product,
        wa_product_tenant_id: waCtx.wa_product_tenant_id,
        booking_company_id: waCtx.booking_company_id,
        ...(remoteError ? { wa_inventory_error: remoteError } : {}),
      });
    }

    // GET /v1/instances/:id
    if (req.method === "GET" && route.length === 2 && route[0] === "instances") {
      const instanceId = route[1];
      const auth = await authenticateFlowRequest(req, { requireScope: "instances:read", route: `/v1/instances/${instanceId}` });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId } = auth.ctx;
      const { data, error } = await supabase.from("whatsapp_connections")
        .select("id, instance_name, name, status, settings, created_at, updated_at")
        .eq("workspace_id", workspaceId).eq("id", instanceId).maybeSingle();
      if (error) return jsonResponse({ error: error.message }, 500);
      if (!data) return jsonResponse({ error: "Instância não encontrada" }, 404);
      const waCtx = await resolveWaContext(supabase, workspaceId);
      return jsonResponse({ data: mapInstance(data, waCtx), wa_tenant_id: waCtx.wa_tenant_id, wa_product: waCtx.wa_product, wa_product_tenant_id: waCtx.wa_product_tenant_id, booking_company_id: waCtx.booking_company_id });
    }

    // GET /v1/bots (?all=1 inclui rascunhos)
    if (req.method === "GET" && route.length === 1 && route[0] === "bots") {
      const auth = await authenticateFlowRequest(req, { requireScope: "bots:read", route: "/v1/bots" });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId } = auth.ctx;
      const includeAll = url.searchParams.get("all") === "1";
      let query = supabase.from("chatbot_flows")
        .select("id, name, description, is_published, updated_at, created_at, public_id")
        .eq("workspace_id", workspaceId).order("updated_at", { ascending: false }).limit(200);
      if (!includeAll) query = query.eq("is_published", true);
      const { data, error } = await query;
      if (error) return jsonResponse({ error: error.message }, 500);
      return jsonResponse({ data: (data || []).map((bot) => ({
        id: bot.id, public_id: bot.public_id ?? null, name: bot.name,
        description: bot.description ?? null, is_published: !!bot.is_published,
        status: bot.is_published ? "published" : "draft",
        created_at: bot.created_at, updated_at: bot.updated_at,
      })) });
    }

    // GET /v1/bots/:id
    if (req.method === "GET" && route.length === 2 && route[0] === "bots") {
      const botId = route[1];
      const auth = await authenticateFlowRequest(req, { requireScope: "bots:read", route: `/v1/bots/${botId}` });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId } = auth.ctx;
      const { data, error } = await supabase.from("chatbot_flows")
        .select("id, name, description, is_published, updated_at, created_at, public_id")
        .eq("workspace_id", workspaceId).eq("id", botId).maybeSingle();
      if (error) return jsonResponse({ error: error.message }, 500);
      if (!data) return jsonResponse({ error: "Bot não encontrado" }, 404);
      return jsonResponse({ data: { ...data, status: data.is_published ? "published" : "draft" } });
    }

    // POST /v1/bots/:id/run
    if (req.method === "POST" && route.length === 3 && route[0] === "bots" && route[2] === "run") {
      const botId = route[1];
      const auth = await authenticateFlowRequest(req, { requireScope: "bots:run", route: `/v1/bots/${botId}/run` });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId } = auth.ctx;
      const { data: bot, error: botErr } = await supabase.from("chatbot_flows")
        .select("id").eq("workspace_id", workspaceId).eq("id", botId).maybeSingle();
      if (botErr) return jsonResponse({ error: botErr.message }, 500);
      if (!bot) return jsonResponse({ error: "Bot não encontrado" }, 404);

      let body = {};
      try { body = await req.json(); } catch {
        return jsonResponse({ error: "Body inválido (JSON esperado)" }, 400);
      }
      const contactId = typeof body.contact_id === "string" ? body.contact_id.trim() : "";
      const message = typeof body.message === "string" ? body.message : "";
      const channelId = typeof body.channel_id === "string" && body.channel_id.trim() ? body.channel_id.trim() : "api";
      const reset = body.reset === true;
      if (!contactId || contactId.length > 128) return jsonResponse({ error: "contact_id obrigatório (1..128 chars)" }, 400);
      if (message.length > 8000) return jsonResponse({ error: "message excede 8000 caracteres" }, 400);

      const { data: runResult, error: runErr } = await supabase.functions.invoke("chatbot-runtime", {
        body: { flow_id: botId, contact_id: contactId, message, channel_id: channelId, reset },
      });
      if (runErr) return jsonResponse({ error: runErr.message }, 502);
      return jsonResponse({ data: runResult });
    }

    // GET /v1/sessions?bot_id=&contact_id=
    if (req.method === "GET" && route.length === 1 && route[0] === "sessions") {
      const auth = await authenticateFlowRequest(req, { requireScope: "sessions:read", route: "/v1/sessions" });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId } = auth.ctx;
      const botId = url.searchParams.get("bot_id");
      const contactId = url.searchParams.get("contact_id");
      let query = supabase.from("conversation_sessions").select("*")
        .eq("workspace_id", workspaceId).order("last_interaction_at", { ascending: false }).limit(100);
      if (botId) query = query.eq("flow_id", botId);
      if (contactId) query = query.eq("contact_id", contactId);
      const { data, error } = await query;
      if (error) return jsonResponse({ error: error.message }, 500);
      return jsonResponse({ data });
    }


    // POST /v1/workspace/members/sync — Booking sincroniza membros (idempotente).
    // Chave determina o workspace; company_id precisa ser o do vínculo Booking.
    // Body: { company_id, members: [{ employee_id, email, display_name?, role, status? }] }
    // role: owner|admin|editor|viewer. status: active (padrão) | inactive/desligado.
    // Ausente da lista ou inativo = acesso revogado (membro + credencial).
    if (req.method === "POST" && route.length === 3 && route[0] === "workspace" && route[1] === "members" && route[2] === "sync") {
      const auth = await authenticateFlowRequest(req, { requireScope: null, route: "/v1/workspace/members/sync" });
      if (auth.error) return jsonResponse(auth.error.body, auth.error.status);
      const { supabase, workspaceId, scopes } = auth.ctx;
      if (!scopes.includes("members:sync") && !scopes.includes("workspace:read")) {
        return jsonResponse({ error: "Chave sem escopo necessário: members:sync", code: "insufficient_scope" }, 403);
      }
      let body;
      try { body = await req.json(); } catch { return jsonResponse({ error: "JSON inválido" }, 400); }
      const companyId = String(body?.company_id ?? "").trim();
      const members = Array.isArray(body?.members) ? body.members : null;
      if (!companyId || !members) return jsonResponse({ error: "company_id e members[] são obrigatórios" }, 400);
      const { data: link } = await supabase.from("booking_workspace_links")
        .select("external_company_id").eq("source", "booking").eq("workspace_id", workspaceId).maybeSingle();
      if (!link) return jsonResponse({ error: "Workspace não provisionado pelo Booking" }, 403);
      if (String(link.external_company_id) !== companyId) {
        return jsonResponse({ error: "company_id não corresponde ao workspace da chave", code: "company_mismatch" }, 403);
      }
      // Nome do workspace = empresa do Booking (nunca e-mail).
      const rawWsName = String(body?.workspace?.name ?? body?.company_name ?? "").trim();
      const wsName = rawWsName.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "").replace(/\s+Workspace$/i, "").replace(/\s+/g, " ").trim();
      if (wsName && wsName.toLowerCase() !== "workspace") {
        await supabase.from("workspaces").update({ name: wsName }).eq("id", workspaceId);
        await supabase.from("booking_workspace_links").update({ company_name: wsName })
          .eq("source", "booking").eq("workspace_id", workspaceId);
      }
      const ROLES = ["owner", "admin", "editor", "viewer"];
      const activeIds = new Set();
      const results = [];
      for (const m of members) {
        const employeeId = String(m?.employee_id ?? "").trim();
        const email = String(m?.email ?? "").trim().toLowerCase();
        const role = String(m?.role ?? "viewer").trim().toLowerCase();
        const status = String(m?.status ?? "active").trim().toLowerCase();
        if (!employeeId || !email || !ROLES.includes(role)) {
          return jsonResponse({ error: `Membro inválido (employee_id, email e role owner/admin/editor/viewer): ${employeeId || email || "?"}` }, 400);
        }
        if (["inactive", "desligado", "revoked", "disabled"].includes(status)) {
          results.push({ employee_id: employeeId, status: "revoked" });
          continue;
        }
        activeIds.add(employeeId);
        let { data: profile } = await supabase.from("profiles").select("id").ilike("email", email).maybeSingle();
        let userId = profile?.id ?? null;
        if (!userId) {
          const { data: users, error: listErr } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
          if (listErr) return jsonResponse({ error: "Falha ao consultar usuários", details: listErr.message }, 500);
          userId = users.users.find((u) => u.email?.toLowerCase() === email)?.id ?? null;
        }
        if (!userId) {
          const { data: created, error: createErr } = await supabase.auth.admin.createUser({
            email, email_confirm: true,
            user_metadata: { display_name: m.display_name || undefined },
          });
          if (createErr || !created?.user) return jsonResponse({ error: "Falha ao criar usuário do membro", details: createErr?.message }, 500);
          userId = created.user.id;
        }
        if (m.display_name) {
          await supabase.from("profiles").update({ display_name: String(m.display_name) }).eq("id", userId);
        }
        const { data: existingMember } = await supabase.from("workspace_members")
          .select("source,local_role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
        const wasLocal = existingMember?.source === "flow" || existingMember?.source === "both";
        const { error: memberErr } = await supabase.from("workspace_members").upsert({
          workspace_id: workspaceId, user_id: userId, role,
          source: wasLocal ? "both" : "booking",
          local_role: existingMember?.local_role ?? null,
          external_company_id: companyId, external_employee_id: employeeId, revoked_at: null,
          updated_at: new Date().toISOString(),
        }, { onConflict: "workspace_id,user_id" });
        if (memberErr) return jsonResponse({ error: "Falha ao sincronizar membro", details: memberErr.message }, 500);
        if (role === "owner") {
          await supabase.from("workspaces").update({ owner_id: userId }).eq("id", workspaceId);
        }
        results.push({ employee_id: employeeId, user_id: userId, role, status: "active" });
      }
      // Revoga sincronizados ausentes/inativos (não mexe em membro manual/standalone).
      const { data: synced } = await supabase.from("workspace_members")
        .select("user_id,external_employee_id,source,local_role")
        .eq("workspace_id", workspaceId).in("source", ["booking", "both"]).eq("external_company_id", companyId);
      let revoked = 0;
      for (const row of synced ?? []) {
        if (row.external_employee_id && activeIds.has(String(row.external_employee_id))) continue;
        if (row.source === "both") {
          // Também é membro local do Flow: perde só a origem Booking.
          const { error: downErr } = await supabase.from("workspace_members").update({
            source: "flow", role: row.local_role || "editor",
            external_company_id: null, external_employee_id: null, revoked_at: null,
            updated_at: new Date().toISOString(),
          }).eq("workspace_id", workspaceId).eq("user_id", row.user_id);
          if (!downErr) revoked++;
          continue;
        }
        await supabase.from("flow_workspace_credentials").delete()
          .eq("workspace_id", workspaceId).eq("user_id", row.user_id);
        const { error: delErr } = await supabase.from("workspace_members").delete()
          .eq("workspace_id", workspaceId).eq("user_id", row.user_id);
        if (!delErr) revoked++;
      }
      return jsonResponse({ success: true, workspace_id: workspaceId, company_id: companyId,
        active: activeIds.size, revoked, members: results });
    }

    return jsonResponse({ error: "Rota não encontrada" }, 404);
  } catch (error) {
    console.error("[flow-api] erro não tratado:", error);
    return jsonResponse({ error: "Erro interno" }, 500);
  }
});
