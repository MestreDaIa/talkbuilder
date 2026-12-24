/**
 * WhatsApp API — proxy do Zailom Flow para o zailom-wa-service.
 *
 * IMPORTANTE: o frontend NÃO fala mais com a Evolution direto.
 * Todas as chamadas vão para `${VITE_BACKEND_URL}/api/wa/*`, que autentica
 * o usuário pela sessão do Supabase e usa a `zwa_live_` do workspace.
 *
 * O nome `evoApi` foi mantido por compatibilidade com os call sites
 * existentes (WhatsAppInstanceSettings, IntegrationsSettings, EmbedSnippets,
 * BotSettingsDialog, whatsappRuntimeService).
 */
import { getSupabase } from "@/lib/supabaseClient";

const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL as string) || "https://api-flowbuilder.zailom.com";

async function currentWorkspaceContext(): Promise<{ token: string; workspaceId: string }> {
  const supabase = getSupabase();
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  const userId = session?.user?.id;
  if (!token || !userId) throw new Error("Sessão expirada. Faça login novamente.");

  // 1 usuário = 1 workspace lógico. O backend usa esse workspaceId
  // para resolver/provisionar a zwa_live_ do tenant no wa-service.
  const workspaceId = userId;
  return { token, workspaceId };
}

async function waRequest<T = any>(
  path: string,
  init: { method?: string; body?: any } = {}
): Promise<T> {
  const { token, workspaceId } = await currentWorkspaceContext();
  const method = init.method || "GET";
  const hasBody = init.body !== undefined;
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method,
    headers: {
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${token}`,
      "x-workspace-id": workspaceId,
      // Slug da rota atual (/<slug>/workspace/...): desambigua o vínculo
      // Booking quando o usuário pertence a várias empresas.
      "x-workspace-slug": window.location.pathname.split("/").filter(Boolean)[0] || "",
    },
    // Fastify rejects an empty request when Content-Type is application/json.
    // Bodyless POST/DELETE requests must omit that header.
    body: hasBody ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    // Hub/server error envelopes vary: { error: "msg", code }, { error:
    // { code, message, details } } or { message }. Preserve code/details so
    // screens can show a specific message instead of a raw JSON blob.
    const envelope = data?.error && typeof data.error === "object" ? data.error : null;
    const msg =
      envelope?.message ||
      (typeof data?.error === "string" ? data.error : null) ||
      data?.message ||
      `wa-service ${res.status}`;
    const err: any = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    err.code = envelope?.code || data?.code || null;
    err.status = res.status;
    err.details = envelope?.details ?? data?.details ?? data;
    throw err;
  }
  return data as T;
}

export type WhatsAppConnectMethod = "qr" | "pairing";

export interface PairingCodeError {
  code: string;
  message: string;
  upstream?: unknown;
}

/**
 * Normaliza o número do fluxo "conectar com número de telefone".
 * Aceita formatação (+55 (11) 99999-9999) e devolve só dígitos com DDI,
 * que é o formato esperado pelo Hub/Evolution. Lança erro específico
 * (code=invalid_number) antes de qualquer chamada de rede.
 */
export function normalizeWhatsAppNumber(value?: string | null): string | undefined {
  if (value == null || String(value).trim() === "") return undefined;
  const digits = String(value).replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    const err: any = new Error(
      "Número inválido: informe o WhatsApp com DDI + DDD + número (ex.: +55 11 99999-9999)."
    );
    err.code = "invalid_number";
    throw err;
  }
  return digits;
}

/** Código de pareamento do WhatsApp: 8 caracteres, exibido como XXXX-XXXX. */
export function formatPairingCode(value?: string | null): string | null {
  if (!value) return null;
  const normalized = String(value).replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(normalized)) return null;
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

/** Mensagem específica (PT) para cada falha do código de pareamento. */
export function pairingErrorMessage(error: any): string {
  const code = error?.code || error?.pairing_code_error?.code || error?.pairingCodeError?.code;
  switch (code) {
    case "invalid_number":
    case "pairing_number_invalid":
    case "validation_error":
      return "Número inválido: confira o DDI + DDD + número do WhatsApp (ex.: +55 11 99999-9999) e tente de novo.";
    case "pairing_code_not_returned":
      return "O serviço WhatsApp não devolveu o código de pareamento para esse número. Confira se o número está correto, gere um novo código ou conecte pelo QR Code.";
    case "pairing_code_invalid_format":
      return "O serviço WhatsApp devolveu um código de pareamento em formato inválido. Gere um novo código ou conecte pelo QR Code.";
    case "pairing_code_upstream_error":
      return "O WhatsApp recusou gerar o código para esse número. Confira se ele tem WhatsApp ativo, gere um novo código ou conecte pelo QR Code.";
    case "instance_already_connected":
      return "Esta instância já está conectada.";
    default:
      return (
        error?.pairing_code_error?.message ||
        error?.pairingCodeError?.message ||
        error?.message ||
        "Não foi possível gerar o código de pareamento. Tente de novo ou conecte pelo QR Code."
      );
  }
}

function resolveNumberArg(
  arg?: string | { number?: string | null } | null
): string | undefined {
  return normalizeWhatsAppNumber(typeof arg === "string" ? arg : arg?.number);
}

/**
 * Normaliza create/connect do Hub para um contrato único na UI:
 * qr_code/qrCode/base64 + pairing_code/pairingCode (XXXX-XXXX cru, 8 chars)
 * + pairing_code_error/pairingCodeError. Nunca usa `code` como pareamento:
 * esse campo é o payload cru do QR. Se o número foi pedido e nenhum código
 * utilizável voltou, sintetiza o erro específico mesmo com Hub antigo.
 */
function normalizeConnectResult(data: any, requestedNumber?: string) {
  if (!data || typeof data !== "object") return data;
  const qr =
    [data.qr_code, data.qrCode, data.base64, data.qrcode?.base64, data.qrcode?.qr_code,
     data.data?.qr_code, data.data?.qrCode, data.data?.base64, data.data?.qrcode?.base64]
      .find((v) => typeof v === "string" && v.trim().length > 0) || null;
  const rawPairing =
    data.pairing_code ?? data.pairingCode ?? data.qrcode?.pairingCode ??
    data.data?.pairing_code ?? data.data?.pairingCode ?? data.data?.qrcode?.pairingCode ?? null;
  let pairingCode = formatPairingCode(rawPairing)?.replace("-", "") ?? null;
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

const enc = encodeURIComponent;

export const evoApi = {
  /** Refaz o vínculo do workspace com o wa-service (tenant compartilhado). */
  async reprovision() {
    return waRequest<any>("/api/wa/reprovision", { method: "POST" });
  },
  /** Diagnóstico do vínculo (tenant, produto, instâncias vistas). */
  async diagnose() {
    return waRequest<any>("/api/wa/diagnose");
  },
  // --- Instâncias -----------------------------------------------------------
  /** Lista instâncias — lança erro (usado na sincronização manual). */
  async listInstancesStrict(): Promise<any[]> {
    const data = await waRequest<any>("/api/wa/instances");
    return Array.isArray(data) ? data : data?.data || data?.instances || [];
  },
  async fetchInstances() {
    try { return await evoApi.listInstancesStrict(); } catch { return []; }
  },

  async fetchInstance(instanceName: string) {
    try { return await waRequest<any>(`/api/wa/instances/${enc(instanceName)}`); } catch { return null; }
  },
  /**
   * Cria a instância. Com `number` (DDI+DDD+número), o Hub já pede o código
   * de pareamento na criação e devolve pairing_code/pairing_code_error.
   */
  async createInstance(
    instanceName: string,
    numberOrOptions?: string | { number?: string | null } | null
  ) {
    const number = resolveNumberArg(numberOrOptions);
    try {
      const data = await waRequest<any>("/api/wa/instances", {
        method: "POST",
        body: { name: instanceName, ...(number ? { number } : {}) },
      });
      return normalizeConnectResult(data, number);
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (/exist|already/i.test(msg)) {
        // Já existe: quem chama deve seguir para o connect (com o número,
        // se o método escolhido for código) em vez de tratar como erro.
        return { instance: { instanceName }, alreadyExists: true };
      }
      throw err;
    }
  },
  async deleteInstance(instanceName: string) {
    await waRequest(`/api/wa/instances/${enc(instanceName)}`, { method: "DELETE" });
    return true;
  },
  async logoutInstance(instanceName: string) {
    try { await waRequest(`/api/wa/instances/${enc(instanceName)}/logout`, { method: "POST" }); return true; }
    catch { return false; }
  },
  /**
   * Conecta a instância: sem número devolve o QR Code; com número devolve
   * também pairing_code (ou pairing_code_error específico). Nome getQrCode
   * mantido por compatibilidade; connectInstance é o alias explícito.
   */
  async getQrCode(
    instanceName: string,
    numberOrOptions?: string | { number?: string | null } | null
  ) {
    try { return await evoApi.getQrCodeStrict(instanceName, numberOrOptions); } catch { return null; }
  },
  /** Variante estrita para telas que precisam exibir o erro real do backend. */
  async getQrCodeStrict(
    instanceName: string,
    numberOrOptions?: string | { number?: string | null } | null
  ) {
    const number = resolveNumberArg(numberOrOptions);
    const data = await waRequest<any>(`/api/wa/instances/${enc(instanceName)}/connect`, {
      method: "POST",
      body: number ? { number } : {},
    });
    return normalizeConnectResult(data, number);
  },
  async connectInstance(
    instanceName: string,
    numberOrOptions?: string | { number?: string | null } | null
  ) {
    return evoApi.getQrCodeStrict(instanceName, numberOrOptions);
  },
  async getInstanceStatus(instanceName: string) {
    try { return await waRequest<any>(`/api/wa/instances/${enc(instanceName)}/status`); } catch { return null; }
  },
  /** Variante estrita: permite distinguir instância inexistente de falha de consulta. */
  async getInstanceStatusStrict(instanceName: string) {
    return waRequest<any>(`/api/wa/instances/${enc(instanceName)}/status`);
  },

  // --- Webhook / Settings ---------------------------------------------------
  async fetchWebhook(instanceName: string) {
    try { return await waRequest<any>(`/api/wa/instances/${enc(instanceName)}/webhook`); } catch { return null; }
  },
  async setWebhook(
    instanceName: string,
    webhookData: { enabled: boolean; url: string; byEvents?: boolean; base64?: boolean; events?: string[] }
  ) {
    return waRequest<any>(`/api/wa/instances/${enc(instanceName)}/webhook`, {
      method: "POST",
      body: webhookData,
    });
  },
  async fetchSettings(instanceName: string) {
    try { return await waRequest<any>(`/api/wa/instances/${enc(instanceName)}/settings`); } catch { return null; }
  },
  async setSettings(instanceName: string, settings: Record<string, any>) {
    return waRequest<any>(`/api/wa/instances/${enc(instanceName)}/settings`, {
      method: "POST",
      body: settings,
    });
  },

  // --- Bot (pass-through) ---------------------------------------------------
  async fetchEvolutionBot(instanceName: string) {
    try { return await waRequest<any>(`/api/wa/instances/${enc(instanceName)}/bot`); } catch { return null; }
  },
  async setEvolutionBot(instanceName: string, data: any) {
    return waRequest<any>(`/api/wa/instances/${enc(instanceName)}/bot`, {
      method: "POST",
      body: data,
    });
  },
  async deleteEvolutionBot(instanceName: string) {
    try { await waRequest(`/api/wa/instances/${enc(instanceName)}/bot`, { method: "DELETE" }); return true; }
    catch { return false; }
  },

  // --- Envio ----------------------------------------------------------------
  async sendText(instanceName: string, number: string, text: string) {
    return waRequest<any>("/api/wa/messages/text", {
      method: "POST",
      body: { instance: instanceName, to: number, text },
    });
  },
  async sendButtons(instanceName: string, number: string, text: string, buttons: any[]) {
    return waRequest<any>("/api/wa/messages/buttons", {
      method: "POST",
      body: {
        instance: instanceName,
        to: number,
        text,
        buttons: (buttons || []).map((b) => ({ id: b.id, label: b.label })),
      },
    });
  },
};
