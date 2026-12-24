/**
 * zailom-wa-service client + HMAC verification.
 *
 * O Flow NUNCA mais fala com a Evolution direto: toda operação (criar
 * instância, ler QR, enviar texto, configurar webhook) passa por
 * https://wa.zailom.com com uma chave `zwa_live_...` por workspace.
 *
 * Provisionamento é lazy: na primeira chamada de qualquer workspace o
 * backend cria o tenant (product=flow, product_tenant_id=workspace.id) e a
 * key via /v1/admin/tenants + /v1/admin/api-keys usando WA_SERVICE_ADMIN_TOKEN.
 */
import crypto from "crypto";
import { supabase } from "./supabase.js";

export const WA_SERVICE_URL: string =
  process.env.WA_SERVICE_URL || "https://wa.zailom.com";
const WA_ADMIN_TOKEN: string = process.env.WA_SERVICE_ADMIN_TOKEN || "";
const WA_WEBHOOK_SECRET: string = process.env.WA_WEBHOOK_SIGNING_SECRET || "";
const WA_PRODUCT = "flow";
/** Produto usado pelo Zailom Booking no wa-service (tenant compartilhado). */
const WA_SHARED_PRODUCT = process.env.WA_SHARED_TENANT_PRODUCT || "booking";


// ----------------------------------------------------------------------------
// HMAC
// ----------------------------------------------------------------------------

/** Verifica assinatura `X-Zailom-Signature: sha256=<hex>` sobre o corpo cru. */
export function verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
  if (!WA_WEBHOOK_SECRET) {
    console.error("[wa-service] WA_WEBHOOK_SIGNING_SECRET não configurado; webhook será rejeitado.");
    return false;
  }
  if (!signatureHeader) return false;
  const provided = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice(7)
    : signatureHeader;
  const body = typeof rawBody === "string" ? Buffer.from(rawBody) : rawBody;
  const expected = crypto.createHmac("sha256", WA_WEBHOOK_SECRET).update(body).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

// ----------------------------------------------------------------------------
// HTTP helpers
// ----------------------------------------------------------------------------

async function waFetch<T = any>(
  path: string,
  init: { method?: string; body?: any; apiKey?: string; admin?: boolean; query?: Record<string, any> } = {}
): Promise<T> {
  const url = new URL(path.replace(/^\//, ""), WA_SERVICE_URL.replace(/\/?$/, "/"));
  if (init.query) for (const [k, v] of Object.entries(init.query)) if (v != null) url.searchParams.set(k, String(v));

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (init.admin) {
    if (!WA_ADMIN_TOKEN) throw new Error("WA_SERVICE_ADMIN_TOKEN missing");
    headers["X-Admin-Token"] = WA_ADMIN_TOKEN;
    headers["Authorization"] = `Bearer ${WA_ADMIN_TOKEN}`;
  } else if (init.apiKey) {
    headers["Authorization"] = `Bearer ${init.apiKey}`;
  }

  const res = await fetch(url.toString(), {
    method: init.method || "GET",
    headers,
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    // Hub envelope: { error: { code, message, details } } (or a plain string
    // from older routes). Preserve code/details for specific UI messages.
    const envelope = data?.error && typeof data.error === "object" ? data.error : null;
    const msg =
      envelope?.message ||
      (typeof data?.error === "string" ? data.error : null) ||
      data?.message ||
      `wa-service ${res.status}`;
    const err: any = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    err.status = res.status;
    err.code = envelope?.code || data?.code || null;
    err.details = envelope?.details ?? data?.details;
    err.body = data;
    throw err;
  }
  return data as T;
}

// ----------------------------------------------------------------------------
// Tenant provisioning (workspace -> tenant + key)
// ----------------------------------------------------------------------------

interface WorkspaceCreds {
  tenantId: string;
  bookingCompanyId?: string | null;
  apiKey: string;
  workspaceId: string;
}

const credsCache = new Map<string, WorkspaceCreds>();

/**
 * Descobre o company_id do Booking associado a este workspace (contas embedadas).
 * Se existir, o Flow COMPARTILHA o tenant do Booking no wa-service — é assim que
 * as instâncias criadas em qualquer um dos dois produtos aparecem nos dois.
 */
async function findBookingCompanyId(workspaceId: string, workspaceSlug?: string | null): Promise<string | null> {
  if (String(process.env.WA_SHARED_TENANT || "true").toLowerCase() === "false") return null;

  // CAUSA REAL do não-sincronismo (2026-12-23): o provisionamento Booking→Flow
  // grava o vínculo em booking_workspace_links (source=booking,
  // external_company_id=company_id, workspace_id=<workspace Flow>) e
  // DELIBERADAMENTE não grava profiles.embed_company_id (relação N:N, ver
  // exchange-booking-embed-token/provision-account). A correção anterior
  // procurava só profiles.embed_company_id e ainda consultava
  // workspace_members por workspace_id=<user_id> (direção invertida: o
  // frontend envia x-workspace-id=user_id). Resultado: companyId sempre null,
  // tenant flow/<user_id> em vez de booking/<company_id>, e cada produto só
  // via a própria instância. A fonte de verdade é booking_workspace_links.

  // 1) workspaceId já é o workspace Flow provisionado.
  const { data: direct } = await supabase
    .from("booking_workspace_links")
    .select("external_company_id, workspace_id")
    .eq("source", "booking")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if ((direct as any)?.external_company_id) return String((direct as any).external_company_id);

  // 2) workspaceId é o user_id (modelo atual do frontend): resolve os
  //    workspaces dos quais ele é membro e procura o vínculo Booking deles.
  const { data: memberships } = await supabase
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", workspaceId);
  let memberWorkspaceIds = Array.from(
    new Set(((memberships || []) as any[]).map((m) => m.workspace_id).filter(Boolean).map(String))
  );
  // Usuário pode ter várias empresas: o slug da rota atual desambigua.
  if (workspaceSlug && memberWorkspaceIds.length > 1) {
    const { data: slugWs } = await supabase
      .from("workspaces")
      .select("id")
      .eq("slug", workspaceSlug)
      .in("id", memberWorkspaceIds)
      .maybeSingle();
    if ((slugWs as any)?.id) memberWorkspaceIds = [String((slugWs as any).id)];
  }
  if (memberWorkspaceIds.length) {
    const { data: links } = await supabase
      .from("booking_workspace_links")
      .select("external_company_id, workspace_id")
      .eq("source", "booking")
      .in("workspace_id", memberWorkspaceIds);
    const hit = ((links || []) as any[]).find((l) => l?.external_company_id);
    if (hit?.external_company_id) return String(hit.external_company_id);
  }

  // 3) Fallback legado: perfis antigos com embed_company_id gravado.
  const { data: self } = await supabase
    .from("profiles")
    .select("embed_company_id")
    .eq("id", workspaceId)
    .maybeSingle();
  if ((self as any)?.embed_company_id) return String((self as any).embed_company_id);

  const { data: members } = await supabase
    .from("workspace_members")
    .select("user_id")
    .eq("workspace_id", workspaceId);
  const ids = ((members || []) as any[]).map((m) => m.user_id).filter(Boolean);
  if (!ids.length) return null;
  const { data: profs } = await supabase
    .from("profiles")
    .select("embed_company_id")
    .in("id", ids);
  const legacy = ((profs || []) as any[]).find((p) => p?.embed_company_id);
  return legacy?.embed_company_id ? String(legacy.embed_company_id) : null;
}


/** Cria (ou recupera) o tenant no wa-service — idempotente. */
async function ensureTenant(product: string, productTenantId: string, name: string): Promise<string> {
  try {
    const tenant = await waFetch<any>("/v1/admin/tenants", {
      admin: true,
      method: "POST",
      body: { product, product_tenant_id: productTenantId, name },
    });
    const id = tenant?.id || tenant?.tenant_id || tenant?.tenant?.id;
    if (id) return String(id);
  } catch (err: any) {
    if (err?.status !== 409 && err?.status !== 400) throw err;
  }
  // Já existe → procura na listagem
  const list = await waFetch<any>("/v1/admin/tenants", {
    admin: true,
    query: { product, product_tenant_id: productTenantId },
  });
  const arr: any[] = Array.isArray(list) ? list : list?.data || list?.tenants || [];
  const found = arr.find(
    (t) => String(t?.product_tenant_id ?? "") === String(productTenantId) && (!t?.product || t.product === product)
  );
  const id = found?.id || found?.tenant_id;
  if (!id) throw new Error(`wa-service: tenant ${product}/${productTenantId} não encontrado nem criado`);
  return String(id);
}

export async function getWorkspaceCredentials(workspaceId: string, workspaceSlug?: string | null): Promise<WorkspaceCreds> {
  // Resolve o vínculo ANTES do cache: se a empresa foi provisionada depois
  // do primeiro uso, o tenant flow/<workspace> em cache não pode prevalecer.
  const companyId = await findBookingCompanyId(workspaceId, workspaceSlug);
  const cached = credsCache.get(workspaceId);
  if (cached && (cached.bookingCompanyId ?? null) === companyId) return cached;
  if (cached) credsCache.delete(workspaceId);

  const { data: ws } = await supabase
    .from("workspaces")
    .select("id, name, slug, wa_service_tenant_id, wa_service_api_key")
    .eq("id", workspaceId)
    .maybeSingle();

  // Fallback: contas onde 1 usuário = 1 workspace lógico (não existe linha em `workspaces`)
  let profile: any = null;
  if (!ws) {
    const { data: prof } = await supabase
      .from("profiles")
      .select("id, full_name, slug, email")
      .eq("id", workspaceId)
      .maybeSingle();
    profile = prof;
    if (!prof) throw new Error(`workspace ${workspaceId} não encontrado`);
  }

  // Regra (Luis, 2026-12-23): só compartilha/sincroniza instâncias com o
  // Booking se o Flow estiver provisionado para a empresa (perfil embedado
  // com embed_company_id). Sem provisionamento, o workspace usa tenant
  // próprio e funciona sozinho. Com provisionamento, um tenant antigo
  // flow/<workspace> gravado antes do vínculo NÃO pode prevalecer: ele é
  // migrado para o tenant compartilhado booking/<company_id>, senão as
  // instâncias de um lado nunca aparecem no outro.
  if (ws?.wa_service_tenant_id && ws?.wa_service_api_key && !companyId) {
    const creds = { tenantId: ws.wa_service_tenant_id, apiKey: ws.wa_service_api_key, workspaceId, bookingCompanyId: companyId };
    credsCache.set(workspaceId, creds);
    return creds;
  }

  // Lazy provisioning — tenant compartilhado com o Booking quando a conta é embedada
  const product = companyId ? WA_SHARED_PRODUCT : WA_PRODUCT;
  const productTenantId = companyId || workspaceId;
  const displayName =
    (ws as any)?.name || (ws as any)?.slug || profile?.full_name || profile?.slug || workspaceId;
  console.log(
    `[wa-service] provisionando tenant ${product}/${productTenantId} para workspace ${workspaceId}` +
      (companyId ? " (compartilhado com o Booking)" : "")
  );
  const tenantId = await ensureTenant(product, productTenantId, displayName);

  if (ws?.wa_service_tenant_id === tenantId && ws?.wa_service_api_key) {
    const creds = { tenantId, apiKey: ws.wa_service_api_key, workspaceId, bookingCompanyId: companyId };
    credsCache.set(workspaceId, creds);
    return creds;
  }


  const keyResp = await waFetch<any>("/v1/admin/api-keys", {
    admin: true,
    method: "POST",
    body: {
      tenant_id: tenantId,
      name: `flow-workspace-${workspaceId}`,
      scopes: ["instances:read", "instances:write", "messages:write", "webhooks:read", "webhooks:write"],
    },
  });
  const plaintext: string = keyResp.plaintext || keyResp.key || keyResp.api_key;
  if (!plaintext) throw new Error("wa-service não retornou plaintext da api-key");

  // O frontend envia x-workspace-id = user_id (1 usuário = 1 workspace
  // lógico); a linha real em workspaces pode ter outro id. Persiste nela
  // também, senão o vínculo se perde a cada restart.
  const { data: memberRows } = await supabase
    .from("workspace_members").select("workspace_id").eq("user_id", workspaceId);
  const workspaceRowIds = Array.from(new Set([
    ...(ws ? [workspaceId] : []),
    ...((memberRows || []).map((m: any) => m.workspace_id).filter(Boolean)),
  ]));
  for (const rowId of workspaceRowIds) {
    await supabase
      .from("workspaces")
      .update({
        wa_service_tenant_id: tenantId,
        wa_service_api_key: plaintext,
        wa_service_provisioned_at: new Date().toISOString(),
      })
      .eq("id", rowId);
  }

  const creds = { tenantId, apiKey: plaintext, workspaceId, bookingCompanyId: companyId };
  credsCache.set(workspaceId, creds);
  return creds;
}


/**
 * Esquece a key/tenant atual do workspace e força novo provisionamento na
 * próxima chamada. Usado para migrar um workspace que já tinha tenant próprio
 * `flow/<workspace_id>` para o tenant compartilhado do Booking.
 */
export async function reprovisionWorkspace(workspaceId: string, workspaceSlug?: string | null): Promise<WorkspaceCreds> {
  credsCache.delete(workspaceId);
  const { data: memberRows } = await supabase
    .from("workspace_members").select("workspace_id").eq("user_id", workspaceId);
  const rowIds = Array.from(new Set([
    workspaceId,
    ...((memberRows || []).map((m: any) => m.workspace_id).filter(Boolean)),
  ]));
  await supabase
    .from("workspaces")
    .update({ wa_service_tenant_id: null, wa_service_api_key: null })
    .in("id", rowIds);
  return getWorkspaceCredentials(workspaceId, workspaceSlug);
}

/** Diagnóstico: mostra como este workspace está mapeado no wa-service. */
export async function diagnoseWorkspace(workspaceId: string, workspaceSlug?: string | null): Promise<any> {
  const out: any = { workspace_id: workspaceId, wa_service_url: WA_SERVICE_URL };
  try {
    out.booking_company_id = await findBookingCompanyId(workspaceId, workspaceSlug);
    out.product = out.booking_company_id ? WA_SHARED_PRODUCT : WA_PRODUCT;
    out.product_tenant_id = out.booking_company_id || workspaceId;
    const creds = await getWorkspaceCredentials(workspaceId, workspaceSlug);
    out.tenant_id = creds.tenantId;
    out.wa_tenant_id = creds.tenantId;
    out.wa_product = out.product;
    out.wa_product_tenant_id = out.product_tenant_id;
    out.api_key_prefix = String(creds.apiKey || "").slice(0, 12);
    const list = await waApi(creds.apiKey).listInstances();
    const arr: any[] = Array.isArray(list) ? list : (list as any)?.data || (list as any)?.instances || [];
    out.instances_count = arr.length;
    out.instances = arr.map((i: any) => i?.name || i?.instanceName || i?.instance?.instanceName).filter(Boolean);
  } catch (err: any) {
    out.error = err?.message || String(err);
    out.details = err?.body;
  }
  return out;
}




/** Cache reverso instance_name -> workspace_id (para o webhook resolver a key). */
export async function findWorkspaceByInstance(instanceName: string): Promise<WorkspaceCreds | null> {
  const { data: binding } = await supabase
    .from("whatsapp_bindings")
    .select("workspace_id")
    .eq("instance_name", instanceName)
    .maybeSingle();
  const wsId = binding?.workspace_id;
  if (!wsId) {
    // fallback: procura pela conexão
    const { data: conn } = await supabase
      .from("whatsapp_connections")
      .select("workspace_id")
      .eq("instance_name", instanceName)
      .maybeSingle();
    if (!conn?.workspace_id) return null;
    return getWorkspaceCredentials(conn.workspace_id).catch(() => null);
  }
  return getWorkspaceCredentials(wsId).catch(() => null);
}

function readInstanceName(item: any): string | null {
  const value =
    item?.name ||
    item?.label ||
    item?.display_name ||
    item?.evoName ||
    item?.evo_name ||
    item?.evolutionName ||
    item?.evolution_name ||
    item?.instanceName ||
    item?.instance_name ||
    item?.instance?.name ||
    item?.instance?.label ||
    item?.instance?.display_name ||
    item?.instance?.evoName ||
    item?.instance?.evo_name ||
    item?.instance?.evolutionName ||
    item?.instance?.evolution_name ||
    item?.instance?.instanceName ||
    item?.instance?.instance_name;
  return value ? String(value) : null;
}

function readInstanceId(item: any): string | null {
  const value =
    item?.id ||
    item?._id ||
    item?.uuid ||
    item?.instanceUuid ||
    item?.instance_uuid ||
    item?.wa_instance_id ||
    item?.waInstanceId ||
    item?.instanceId ||
    item?.instance_id ||
    item?.instance?.id ||
    item?.instance?._id ||
    item?.instance?.uuid ||
    item?.instance?.instanceUuid ||
    item?.instance?.instance_uuid ||
    item?.instance?.wa_instance_id ||
    item?.instance?.waInstanceId ||
    item?.instance?.instanceId ||
    item?.instance?.instance_id;
  return value ? String(value) : null;
}

function instanceListFrom(payload: any): any[] {
  if (Array.isArray(payload)) return payload;
  const candidates = [payload?.data, payload?.instances, payload?.items, payload?.results, payload?.records];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function sameIdentifier(a: string | null | undefined, b: string): boolean {
  if (!a) return false;
  const left = safeDecode(String(a)).trim();
  const right = safeDecode(String(b)).trim();
  return left === right || left.toLowerCase() === right.toLowerCase();
}

function uniqueNonEmpty(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = value ? String(value).trim() : "";
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function deleteCandidatesFrom(item: any, fallback: string): string[] {
  return uniqueNonEmpty([
    readInstanceId(item),
    item?.local_id,
    item?.localId,
    item?.instance?.local_id,
    item?.instance?.localId,
    readInstanceName(item),
    fallback,
  ]);
}

// ----------------------------------------------------------------------------
// High-level API (por workspace)
// ----------------------------------------------------------------------------


// ----------------------------------------------------------------------------
// Pairing code ("conectar com número de telefone")
// ----------------------------------------------------------------------------

export interface PairingCodeError {
  code: string;
  message: string;
  upstream?: unknown;
}

/**
 * Normalizes the optional pairing number: accepts formatting
 * (+55 (11) 99999-9999), forwards digits only (country code + number) to the
 * Hub, and rejects anything outside 10-15 digits with a specific error
 * before any upstream call.
 */
export function normalizePairingNumber(value?: string | null): string | undefined {
  if (value == null || String(value).trim() === "") return undefined;
  const digits = String(value).replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    const err: any = new Error(
      "Número inválido: informe o WhatsApp com DDI + DDD + número (ex.: +55 11 99999-9999)."
    );
    err.status = 400;
    err.code = "invalid_number";
    throw err;
  }
  return digits;
}

/**
 * Normalizes a Hub create/connect response to one contract for the Flow UI:
 * qr_code/qrCode/base64 + pairing_code/pairingCode + pairing_code_error/
 * pairingCodeError. A pairing code is exactly 8 alphanumeric characters;
 * a bare `code` field is the raw QR payload and is never surfaced as one.
 * When a number was requested but no usable code came back, synthesizes the
 * specific error even if an older Hub omitted it.
 */
export function normalizeConnectResult(response: any, requestedNumber?: string) {
  const data = response && typeof response === "object" ? response : {};
  const qr =
    [data.qr_code, data.qrCode, data.base64, data.qrcode?.base64, data.qrcode?.qr_code,
     data.data?.qr_code, data.data?.qrCode, data.data?.base64, data.data?.qrcode?.base64]
      .find((v: any) => typeof v === "string" && v.trim().length > 0) || null;
  const rawPairing =
    data.pairing_code ?? data.pairingCode ?? data.qrcode?.pairingCode ??
    data.data?.pairing_code ?? data.data?.pairingCode ?? data.data?.qrcode?.pairingCode ?? null;
  const normalizedPairing =
    typeof rawPairing === "string" ? rawPairing.replace(/[\s-]/g, "").toUpperCase() : "";
  let pairingCode: string | null = /^[A-Z0-9]{8}$/.test(normalizedPairing) ? normalizedPairing : null;
  let pairingError: PairingCodeError | null =
    data.pairing_code_error ?? data.pairingCodeError ?? data.qrcode?.pairingCodeError ??
    data.data?.pairing_code_error ?? data.data?.pairingCodeError ?? null;
  if (rawPairing && !pairingCode && !pairingError) {
    pairingError = {
      code: "pairing_code_invalid_format",
      message: "Evolution returned a pairing code with an invalid format; use the QR code or retry connect with the number",
    };
  }
  if (requestedNumber && !pairingCode && !pairingError) {
    pairingError = {
      code: "pairing_code_not_returned",
      message: "Evolution did not return a pairing code for this number; retry connect with the number or use the QR code",
    };
  }
  if (pairingCode) pairingError = null;
  return {
    ...data,
    qr_code: qr,
    qrCode: qr,
    base64: qr,
    qrcode: { ...(data.qrcode || {}), base64: qr, pairingCode },
    pairing_code: pairingCode,
    pairingCode,
    pairing_code_error: pairingError,
    pairingCodeError: pairingError,
  };
}

export function waApi(apiKey: string) {
  const call = <T = any>(path: string, init: { method?: string; body?: any; query?: Record<string, any> } = {}) =>
    waFetch<T>(path, { ...init, apiKey });

  // Booking/Flow use the Evolution instance name; wa-service bot routes require its internal UUID.
  const resolveInstanceUuid = async (nameOrId: string): Promise<string> => {
    const value = safeDecode(String(nameOrId ?? "")).trim();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) return value;
    const payload: any = await call<any>("/v1/instances/all-instances");
    const items = instanceListFrom(payload);
    const found = items.find((item) => {
      const names = [item?.evolution_instance_name, item?.evolutionInstanceName, item?.instance_name, item?.instanceName, item?.name, item?.instance?.evolution_instance_name, item?.instance?.evolutionInstanceName, item?.instance?.instance_name, item?.instance?.instanceName, item?.instance?.name].filter(Boolean);
      return names.some((candidate) => sameIdentifier(String(candidate), value)) || sameIdentifier(readInstanceId(item), value);
    });
    const id = readInstanceId(found);
    if (!id) throw new Error(`wa-service: não encontrei o UUID interno da instância compartilhada "${value}" no tenant atual`);
    return id;
  };
  const resolveInstanceDeleteCandidates = async (name: string): Promise<string[]> => {
    try {
      const list: any = await call<any>("/v1/instances/all-instances");
      const arr = instanceListFrom(list);
      const found = arr.find((item) =>
        sameIdentifier(readInstanceName(item), name) ||
        sameIdentifier(readInstanceId(item), name) ||
        deleteCandidatesFrom(item, name).some((candidate) => sameIdentifier(candidate, name))
      );
      if (!found) return [name];
      return deleteCandidatesFrom(found, name);
    } catch (err: any) {
      console.warn("[wa-service] não foi possível resolver id da instância para delete:", err?.message || err);
      return [name];
    }
  };

  // Connect: without a number returns the QR code; with `number` the Hub
  // also generates a pairing code for that WhatsApp number.
  const connectInstance = async (name: string, number?: string | null) => {
    const pairingNumber = normalizePairingNumber(number);
    // wa-service identifica instâncias pelo UUID interno, não pelo nome visível.
    const list: any = await call<any>("/v1/instances/all-instances");
    const instances: any[] = instanceListFrom(list);
    const target = instances.find((item) => {
      const names = [
        item?.name,
        item?.instance_name,
        item?.instanceName,
        item?.evolution_instance_name,
        item?.instance?.name,
        item?.instance?.instance_name,
        item?.instance?.evolution_instance_name,
      ].filter(Boolean).map((value) => String(value).trim().toLowerCase());
      return names.includes(String(name).trim().toLowerCase());
    });
    const id = readInstanceId(target);
    if (!id) {
      const err: any = new Error(`wa-service: não encontrei o UUID da instância "${name}" no tenant atual`);
      err.status = 404;
      err.code = "instance_not_found";
      throw err;
    }
    const response: any = await call<any>(`/v1/instances/${encodeURIComponent(id)}/connect`, {
      method: "POST",
      body: pairingNumber ? { number: pairingNumber } : {},
    });
    const normalized = normalizeConnectResult(response, pairingNumber);
    if (!normalized.qr_code && !normalized.pairing_code) {
      console.warn("[wa-service] connect sem QR nem código de pareamento para Flow", {
        instanceId: id,
        pairingRequested: Boolean(pairingNumber),
        pairingErrorCode: normalized.pairing_code_error?.code || null,
        responseKeys: response && typeof response === "object" ? Object.keys(response) : [],
      });
    }
    return normalized;
  };

  return {
    // Instâncias
    listInstances: () => call<any[]>("/v1/instances/all-instances"),
    getInstance: async (name: string) => { const id = await resolveInstanceUuid(name); return call<any>(`/v1/instances/${encodeURIComponent(id)}`); },
    // With `number`, the Hub requests a pairing code at creation time and
    // returns pairing_code (or pairing_code_error) alongside the QR code.
    createInstance: async (name: string, number?: string | null) => {
      const pairingNumber = normalizePairingNumber(number);
      const response: any = await call<any>("/v1/instances/create", {
        method: "POST",
        body: { name, ...(pairingNumber ? { number: pairingNumber } : {}) },
      });
      return normalizeConnectResult(response, pairingNumber);
    },
    deleteInstance: async (name: string) => {
      const candidates = await resolveInstanceDeleteCandidates(name);
      const failures: Array<{ target: string; status?: number; message: string; body?: any }> = [];
      for (const target of candidates) {
        try {
          const result = await call<any>(`/v1/instances/${encodeURIComponent(target)}/delete`, { method: "DELETE" });
          console.log(`[wa-service] instância ${name} excluída via target ${target}`);
          return result;
        } catch (err: any) {
          failures.push({ target, status: err?.status, message: err?.message || String(err), body: err?.body });
          console.warn(`[wa-service] falha ao excluir ${name} via target ${target}:`, err?.message || err);
        }
      }
      const last = failures[failures.length - 1];
      const error: any = new Error(last?.message || "Falha ao excluir instância no wa-service");
      error.status = last?.status || 500;
      error.body = { attempts: failures };
      throw error;
    },
    logoutInstance: async (name: string) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/logout`, { method: "POST" });
    },
    getQrCode: connectInstance,
    connectInstance,
    getStatus: async (name: string) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/connectionState/${encodeURIComponent(id)}`);
    },
    refreshStatus: async (name: string) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/refresh-status`, { method: "POST" });
    },

    // Config
    setWebhook: async (name: string, data: { url: string; events?: string[]; base64?: boolean; byEvents?: boolean; enabled?: boolean }) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/webhook/set`, { method: "POST", body: data });
    },
    getWebhook: async (name: string) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/webhook/find`);
    },
    setSettings: async (name: string, settings: Record<string, any>) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/settings/set`, { method: "POST", body: settings });
    },
    getSettings: async (name: string) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/settings`);
    },

    // Resolve shared Evolution names to wa-service UUIDs before bot operations.
    setBot: async (name: string, data: Record<string, any>) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/bot`, { method: "POST", body: data });
    },
    getBot: async (name: string) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/bot`);
    },
    deleteBot: async (name: string) => {
      const id = await resolveInstanceUuid(name);
      return call<any>(`/v1/instances/${encodeURIComponent(id)}/bot`, { method: "DELETE" });
    },

    // Mensagens
    sendText: (instance: string, to: string, text: string) =>
      call<any>(`/v1/instances/${encodeURIComponent(instance)}/message/sendText`, {
        method: "POST",
        body: { number: to, to, text, linkPreview: false },
      }),
    sendButtons: (instance: string, to: string, text: string, buttons: Array<{ id: string; label: string }>) =>
      call<any>(`/v1/instances/${encodeURIComponent(instance)}/message/sendButtons`, {
        method: "POST",
        body: { number: to, to, text, footer: "Bot", buttons },
      }),
  };
}
