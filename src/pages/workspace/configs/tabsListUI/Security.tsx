"use client";
import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../../../components/ui/card";
import { FormInputField } from "../forms/components/FormInputField";
import { useForm } from "react-hook-form";
import { Button } from "../../../../components/ui/button";
import { Input } from "../../../../components/ui/input";
import { Label } from "../../../../components/ui/label";
import { Download, Shield, Trash2 } from "lucide-react";
import { useToast } from "../../../../hooks/use-toast";
import { getSupabase } from "../../../../lib/supabaseClient";
import { useAuth } from "../../../../context/AuthContext";
import { fetchWorkspaceContext } from "../../../../lib/workspaceContext";

const schema = z.object({
  pwdActual: z.string().min(1, "Informe a senha atual"),
  newPwd: z.string().min(8, "A nova senha precisa ter pelo menos 8 caracteres").max(72),
  confirmPwd: z.string().min(8, "Confirme a nova senha"),
}).refine((d) => d.newPwd === d.confirmPwd, { message: "A confirmação não confere com a nova senha", path: ["confirmPwd"] });
type FormData = z.infer<typeof schema>;
const inputCls = "bg-white text-gray-900 border-gray-300 placeholder:text-gray-400";
function stripSecrets(v: any): any {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v)
    .filter(([k]) => !/(password|secret|token|api[_-]?key|anon)/i.test(k)).map(([k, x]) => [k, stripSecrets(x)]));
  return v;
}

export default function SecurityConfig() {
  const { toast } = useToast();
  const { user, currentWorkspace, profile, signOut } = useAuth();
  const [provisioned, setProvisioned] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [factors, setFactors] = useState<any[]>([]);
  const [enroll, setEnroll] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema), defaultValues: { pwdActual: "", newPwd: "", confirmPwd: "" },
  });

  useEffect(() => { if (currentWorkspace) fetchWorkspaceContext(currentWorkspace, profile).then((c) => setProvisioned(c.provisioned)); }, [currentWorkspace?.id]);
  const loadFactors = useCallback(async () => {
    const { data } = await getSupabase().auth.mfa.listFactors();
    setFactors((data?.totp ?? []).filter((f: any) => f.status === "verified"));
  }, []);
  useEffect(() => { loadFactors(); }, [loadFactors]);

  async function onSubmit(data: FormData) {
    const supabase = getSupabase();
    if (!user?.email) { toast({ title: "Sessão expirada", description: "Entre novamente para trocar a senha.", variant: "destructive" }); return; }
    // Workspace provisionado: senha contextual conferida no servidor (hash).
    if (currentWorkspace?.id) {
      const { data: res, error } = await supabase.rpc("change_flow_workspace_password",
        { p_workspace_id: currentWorkspace.id, p_current: data.pwdActual, p_new: data.newPwd });
      if (!error && res?.success) { reset(); toast({ title: "Senha atualizada", description: "Sua senha foi alterada com sucesso." }); return; }
      if (!error && res?.code === "wrong_current") { toast({ title: "Senha atual incorreta", description: "Confira a senha atual e tente novamente.", variant: "destructive" }); return; }
      if (!error && res?.code && res.code !== "no_contextual_credential") {
        toast({ title: "Não foi possível trocar a senha", description: res.error || "Tente novamente.", variant: "destructive" }); return;
      }
    }
    // Standalone: reautentica com a senha atual antes de atualizar no Auth.
    const { error: reauthError } = await supabase.auth.signInWithPassword({ email: user.email, password: data.pwdActual });
    if (reauthError) { toast({ title: "Senha atual incorreta", description: "Confira a senha atual e tente novamente.", variant: "destructive" }); return; }
    const { error } = await supabase.auth.updateUser({ password: data.newPwd });
    if (error) { toast({ title: "Não foi possível trocar a senha", description: error.message, variant: "destructive" }); return; }
    reset(); toast({ title: "Senha atualizada", description: "Sua senha foi alterada com sucesso." });
  }

  async function startEnroll() {
    setMfaBusy(true);
    const { data, error } = await getSupabase().auth.mfa.enroll({ factorType: "totp", friendlyName: "Zailom Flow" });
    setMfaBusy(false);
    if (error || !data) { toast({ title: "Não foi possível ativar o 2FA", description: error?.message, variant: "destructive" }); return; }
    setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  }
  async function verifyEnroll() {
    if (!enroll || mfaCode.trim().length < 6) return;
    setMfaBusy(true);
    const supabase = getSupabase();
    const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId: enroll.id });
    if (chErr || !ch) { setMfaBusy(false); toast({ title: "Falha no 2FA", description: chErr?.message, variant: "destructive" }); return; }
    const { error } = await supabase.auth.mfa.verify({ factorId: enroll.id, challengeId: ch.id, code: mfaCode.trim() });
    setMfaBusy(false);
    if (error) { toast({ title: "Código inválido", description: "Confira o código do aplicativo autenticador.", variant: "destructive" }); return; }
    setEnroll(null); setMfaCode(""); await loadFactors();
    toast({ title: "2FA ativado", description: "A autenticação de dois fatores está ativa." });
  }
  async function removeFactor(id: string) {
    setMfaBusy(true);
    const { error } = await getSupabase().auth.mfa.unenroll({ factorId: id });
    setMfaBusy(false);
    if (error) { toast({ title: "Não foi possível desativar o 2FA", description: error.message, variant: "destructive" }); return; }
    await loadFactors(); toast({ title: "2FA desativado" });
  }

  async function exportData() {
    if (!user) return;
    setExporting(true);
    try {
      const supabase = getSupabase();
      const wsId = currentWorkspace?.id ?? null;
      const [prof, memberships, prefs, bots, connections] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
        supabase.from("workspace_members").select("workspace_id,role,source,created_at").eq("user_id", user.id),
        supabase.rpc("get_notification_preferences", { p_workspace_id: wsId }),
        wsId ? supabase.from("chatbot_flows").select("*").eq("workspace_id", wsId).limit(500) : Promise.resolve({ data: [] }),
        wsId ? supabase.from("whatsapp_connections").select("id,instance_name,name,status,created_at,updated_at").eq("workspace_id", wsId).limit(200) : Promise.resolve({ data: [] }),
      ]);
      const payload = stripSecrets({
        exported_at: new Date().toISOString(),
        user: { id: user.id, email: user.email, created_at: user.created_at },
        profile: prof.data ?? null, memberships: memberships.data ?? [],
        workspace: currentWorkspace ?? null, notification_preferences: prefs.data ?? null,
        bots: bots.data ?? [], whatsapp_connections: connections.data ?? [],
      });
      const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = "zailom-flow-meus-dados.json"; a.click();
      URL.revokeObjectURL(url);
      toast({ title: "Exportação pronta", description: "O arquivo JSON com seus dados foi baixado." });
    } catch (e: any) {
      toast({ title: "Falha ao exportar", description: e?.message, variant: "destructive" });
    } finally { setExporting(false); }
  }

  async function deleteAccount() {
    if (deleteConfirm.trim() !== "EXCLUIR" || !deletePassword) return;
    setDeleting(true);
    const { data, error } = await getSupabase().functions.invoke("delete-account",
      { body: { password: deletePassword, confirm: "EXCLUIR" } });
    setDeleting(false);
    if (error || !data?.success) {
      toast({ title: "Não foi possível excluir a conta", description: data?.error || error?.message || "Confira a senha e tente novamente.", variant: "destructive" });
      return;
    }
    toast({ title: "Conta excluída", description: provisioned ? "Sua conta/membro do Flow foi removido. A empresa no Zailom Booking não foi excluída." : "Sua conta e seus dados foram removidos." });
    await signOut(); window.location.href = "/";
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader><CardTitle>Senha</CardTitle><CardDescription>Mantenha sua conta segura</CardDescription></CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <FormInputField label="Senha Atual" name="pwdActual" type="password" autoComplete="current-password" register={register} errors={errors} placeholder="Digite a Senha Atual" />
            <FormInputField label="Nova Senha" name="newPwd" type="password" autoComplete="new-password" register={register} errors={errors} placeholder="Mínimo de 8 caracteres" />
            <FormInputField label="Confirmar Nova Senha" name="confirmPwd" type="password" autoComplete="new-password" register={register} errors={errors} placeholder="Digite a Confirmação da Nova Senha" />
            <Button type="submit" disabled={isSubmitting}>{isSubmitting ? "Salvando..." : "Salvar alterações"}</Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Autenticação de Dois Fatores</CardTitle><CardDescription>Adicione uma camada extra de segurança</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <div className="flex justify-between items-center w-full gap-2 p-4 border rounded-lg">
            <div className="flex items-center gap-3">
              <div className="bg-green-300/60 p-2 rounded-lg"><Shield className="h-8 w-6 text-green-600" /></div>
              <div><p className="text-sm font-semibold text-gray-800">2FA via Aplicativo</p>
              <p className="text-xs text-gray-500">{factors.length ? "Ativo neste login" : "Use o Google Authenticator ou similar"}</p></div>
            </div>
            {factors.length
              ? <Button variant="outline" disabled={mfaBusy} onClick={() => removeFactor(factors[0].id)}>Desativar</Button>
              : <Button variant="outline" disabled={mfaBusy || !!enroll} onClick={startEnroll}>Ativar</Button>}
          </div>
          {enroll && (
            <div className="space-y-3 p-4 border rounded-lg bg-white">
              <p className="text-sm text-gray-700">Escaneie o QR Code no aplicativo autenticador e digite o código de 6 dígitos.</p>
              <img alt="QR Code do 2FA" className="w-44 h-44 bg-white border rounded"
                src={enroll.qr.startsWith("data:") ? enroll.qr : `data:image/svg+xml;utf8,${encodeURIComponent(enroll.qr)}`} />
              <p className="text-xs text-gray-500 break-all">Chave manual: {enroll.secret}</p>
              <div className="flex gap-2">
                <Input inputMode="numeric" maxLength={6} placeholder="000000" value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ""))} className={`${inputCls} max-w-[160px]`} />
                <Button disabled={mfaBusy || mfaCode.length < 6} onClick={verifyEnroll}>Confirmar</Button>
                <Button variant="outline" disabled={mfaBusy} onClick={() => { setEnroll(null); setMfaCode(""); }}>Cancelar</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Zona de Perigo</CardTitle><CardDescription>Ações irreversíveis para a sua conta</CardDescription></CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="bg-red-300/40 border border-red-300/60 rounded-xl p-4 space-y-3">
            <div><p className="font-semibold text-gray-800">Exportar todos os dados</p>
            <p className="text-sm text-gray-600">Baixe uma cópia (JSON) dos seus dados e do workspace atual, sem senhas nem chaves.</p></div>
            <Button className="w-full" variant="outline" disabled={exporting} onClick={exportData}>
              <Download />{exporting ? "Exportando..." : "Exportar"}</Button>
          </div>
          <div className="bg-red-300/40 border border-red-300/60 rounded-xl p-4 space-y-3">
            <div><p className="font-semibold text-gray-800">Excluir conta</p>
            <p className="text-sm text-gray-600">{provisioned
              ? "Remove sua conta e seu acesso de membro no Flow. A empresa e os dados do Zailom Booking NÃO são excluídos."
              : "Isso removerá permanentemente sua conta, seus workspaces próprios e todos os dados."}</p></div>
            {!deleteOpen
              ? <Button className="text-red-600 w-full" variant="outline" onClick={() => setDeleteOpen(true)}><Trash2 />Excluir conta</Button>
              : <div className="space-y-3 bg-white border border-red-200 rounded-lg p-4">
                  <div className="space-y-1"><Label className="text-gray-800">Sua senha</Label>
                    <Input type="password" autoComplete="current-password" value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)} className={inputCls} placeholder="Digite sua senha" /></div>
                  <div className="space-y-1"><Label className="text-gray-800">Digite EXCLUIR para confirmar</Label>
                    <Input value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} className={inputCls} placeholder="EXCLUIR" /></div>
                  <div className="flex gap-2">
                    <Button variant="destructive" disabled={deleting || deleteConfirm.trim() !== "EXCLUIR" || !deletePassword} onClick={deleteAccount}>
                      {deleting ? "Excluindo..." : "Excluir permanentemente"}</Button>
                    <Button variant="outline" disabled={deleting} onClick={() => setDeleteOpen(false)}>Cancelar</Button>
                  </div>
                </div>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
