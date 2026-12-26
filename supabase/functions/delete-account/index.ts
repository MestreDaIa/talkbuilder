// Exclusão real da conta Flow. verify_jwt=true (config.toml).
// Workspace provisionado pelo Booking: remove só conta/membro/credencial Flow;
// workspace/empresa/vínculo do Booking permanecem. Standalone próprio é apagado.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { success: false, error: "Método não permitido" });
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !serviceKey || !anonKey) return json(500, { success: false, error: "Configuração incompleta" });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json(401, { success: false, error: "Sessão expirada. Entre novamente." });

  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user?.email) return json(401, { success: false, error: "Sessão expirada. Entre novamente." });

  let body: any;
  try { body = await req.json(); } catch { return json(400, { success: false, error: "JSON inválido" }); }
  if (body?.confirm !== "EXCLUIR" || typeof body?.password !== "string" || !body.password) {
    return json(400, { success: false, error: "Confirme digitando EXCLUIR e informe sua senha." });
  }

  // Confere a senha: Auth (standalone) ou credencial contextual (provisionado).
  let passwordOk = false;
  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error: signInError } = await anon.auth.signInWithPassword({ email: user.email, password: body.password });
  if (!signInError) passwordOk = true;
  if (!passwordOk) {
    const { data: creds } = await admin.from("flow_workspace_credentials")
      .select("workspace_id").eq("user_id", user.id);
    for (const cred of creds ?? []) {
      const { data: valid } = await admin.rpc("validate_flow_workspace_credential", {
        p_workspace_id: cred.workspace_id, p_email: user.email, p_password: body.password,
      });
      if (valid?.success) { passwordOk = true; break; }
    }
  }
  if (!passwordOk) return json(403, { success: false, error: "Senha incorreta." });

  const { data: memberships } = await admin.from("workspace_members")
    .select("workspace_id,role").eq("user_id", user.id);
  const workspaceIds = [...new Set((memberships ?? []).map((m: any) => m.workspace_id))];
  const { data: links } = workspaceIds.length
    ? await admin.from("booking_workspace_links").select("workspace_id")
        .eq("source", "booking").in("workspace_id", workspaceIds)
    : { data: [] as any[] };
  const provisionedIds = new Set((links ?? []).map((l: any) => l.workspace_id));
  const ownedStandalone = (memberships ?? [])
    .filter((m: any) => m.role === "owner" && !provisionedIds.has(m.workspace_id))
    .map((m: any) => m.workspace_id);

  // Standalone próprio: apaga o workspace (cascade). Provisionado: intocado.
  for (const wsId of ownedStandalone) {
    const { error } = await admin.from("workspaces").delete().eq("id", wsId);
    if (error) return json(500, { success: false, error: "Falha ao excluir workspace próprio.", details: error.message });
  }
  await admin.from("flow_workspace_credentials").delete().eq("user_id", user.id);
  await admin.from("user_notification_preferences").delete().eq("user_id", user.id);
  await admin.from("workspace_members").delete().eq("user_id", user.id);
  await admin.from("profiles").delete().eq("id", user.id);
  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  if (deleteError) return json(500, { success: false, error: "Falha ao excluir a conta.", details: deleteError.message });

  return json(200, {
    success: true,
    provisioned_workspaces_preserved: provisionedIds.size,
    standalone_workspaces_deleted: ownedStandalone.length,
  });
});
