"use client";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../../../components/ui/card";
import { Button } from "../../../../components/ui/button";
import { FormInputField } from "../forms/components/FormInputField";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../components/ui/select";
import { Trash2Icon } from "lucide-react";
import { useToast } from "../../../../hooks/use-toast";
import { Label } from "../../../../components/ui/label";
import { getSupabase } from "../../../../lib/supabaseClient";
import { useAuth } from "../../../../context/AuthContext";
import { InviteMemberDialog } from "../../../../components/settings/InviteMemberDialog";
import { BOOKING_MANAGED_MSG, fetchWorkspaceContext } from "../../../../lib/workspaceContext";

const schema = z.object({ workspaceName: z.string().min(2, "Nome é obrigatório").max(100), fusoHours: z.string().min(2), language: z.string().min(2) });
type FormData = z.infer<typeof schema>;
const ROLE_LABEL: Record<string, string> = { owner: "Proprietário", admin: "Administrador", editor: "Editor", viewer: "Visualizador" };

export default function WorkspaceConfig() {
  const { toast } = useToast();
  const { currentWorkspace, profile } = useAuth();
  const [loading, setLoading] = useState(true);
  const [provisioned, setProvisioned] = useState(false);
  const [myRole, setMyRole] = useState<string>("");
  const [members, setMembers] = useState<any[]>([]);
  const [busyMember, setBusyMember] = useState<string | null>(null);
  const { register, handleSubmit, control, reset, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { workspaceName: "", fusoHours: "America/Sao_Paulo", language: "pt-BR" },
  });

  useEffect(() => {
    if (!currentWorkspace) { setLoading(false); return; }
    let cancelled = false;
    fetchWorkspaceContext(currentWorkspace, profile).then((ctx) => {
      if (cancelled) return;
      setProvisioned(ctx.provisioned);
      setMyRole(String(ctx.workspace.role || ""));
      reset({ workspaceName: ctx.workspace.name, fusoHours: ctx.workspace.timezone, language: ctx.workspace.language });
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [currentWorkspace?.id, reset]);

  const loadMembers = useCallback(() => {
    if (!currentWorkspace) return;
    getSupabase().rpc("get_workspace_members", { target_workspace_id: currentWorkspace.id })
      .then(({ data, error }) => {
        if (error) { console.error(error); setMembers([]); return; }
        setMembers((data ?? []).map((m: any) => ({
          user_id: m.user_id, name: m.display_name || `Usuário ${String(m.user_id).slice(0, 4)}`,
          email: m.email || "Sem e-mail", role: String(m.role || "viewer").toLowerCase(),
          source: String(m.source || "flow"),
          local_role: m.local_role ? String(m.local_role).toLowerCase() : null,
          is_booking: m.is_booking ?? ["booking", "both"].includes(String(m.source || "flow")),
          is_local: m.is_local ?? ["flow", "both"].includes(String(m.source || "flow")),
        })));
      });
  }, [currentWorkspace?.id]);
  useEffect(loadMembers, [loadMembers]);

  async function onSubmit(data: FormData) {
    if (provisioned || !currentWorkspace) return;
    const { error } = await getSupabase().rpc("save_workspace_settings", {
      p_workspace_id: currentWorkspace.id, p_name: data.workspaceName,
      p_timezone: data.fusoHours, p_language: data.language,
    });
    if (error) { toast({ title: "Erro ao salvar", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Workspace Atualizado", description: "As informações do workspace foram atualizadas com sucesso." });
  }

  async function changeRole(member: any, role: string) {
    setBusyMember(member.user_id);
    const { error } = await getSupabase().rpc("update_workspace_member_role",
      { p_workspace_id: currentWorkspace.id, p_user_id: member.user_id, p_role: role });
    setBusyMember(null);
    if (error) { toast({ title: "Não foi possível alterar o papel", description: error.message, variant: "destructive" }); loadMembers(); return; }
    setMembers((prev) => prev.map((m) => m.user_id === member.user_id
      ? { ...m, local_role: role, role: m.source === "both" ? m.role : role } : m));
    toast({ title: "Papel local atualizado", description: member.source === "both"
      ? `${member.name} continua com o papel do Booking; o papel local (${ROLE_LABEL[role]}) vale se a permissão do Booking sair.`
      : `${member.name} agora é ${ROLE_LABEL[role]}.` });
  }
  async function removeMember(member: any) {
    if (!window.confirm(member.source === "both"
      ? `Remover o acesso local de ${member.name}? Ele continua membro pelo Zailom Booking.`
      : `Remover ${member.name} deste workspace?`)) return;
    setBusyMember(member.user_id);
    const { error } = await getSupabase().rpc("remove_workspace_member",
      { p_workspace_id: currentWorkspace.id, p_user_id: member.user_id });
    setBusyMember(null);
    if (error) { toast({ title: "Não foi possível remover", description: error.message, variant: "destructive" }); return; }
    if (member.source === "both") {
      setMembers((prev) => prev.map((m) => m.user_id === member.user_id
        ? { ...m, source: "booking", is_local: false, local_role: null } : m));
      toast({ title: "Acesso local removido", description: `${member.name} continua membro pelo Zailom Booking.` });
    } else {
      setMembers((prev) => prev.filter((m) => m.user_id !== member.user_id));
      toast({ title: "Membro removido" });
    }
  }

  const selectCls = "bg-white text-gray-900 border-gray-300 focus:ring-primary/20";
  return (
    <div className="flex flex-col gap-6">
      <Card className="border-none shadow-sm bg-white overflow-hidden">
        <CardHeader className="border-b border-gray-100 bg-gray-50/50 pb-6">
          <CardTitle className="text-xl font-bold text-gray-800">Geral</CardTitle>
          <CardDescription className="text-gray-500">Configurações operacionais do seu ambiente de trabalho</CardDescription>
        </CardHeader>
        <CardContent className="pt-8">
          {provisioned && <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{BOOKING_MANAGED_MSG}</div>}
          {loading ? <div className="flex items-center justify-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" /></div> : (
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-6 max-w-2xl">
              <FormInputField label="Nome do Workspace" name="workspaceName" register={register} errors={errors}
                placeholder="Ex: Minha Empresa" disabled={provisioned} readOnly={provisioned} />
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-gray-700">Fuso Horário</Label>
                  <Controller name="fusoHours" control={control} render={({ field }) => (
                    <Select onValueChange={field.onChange} value={field.value} disabled={provisioned}>
                      <SelectTrigger className={selectCls}><SelectValue placeholder="Selecione um fuso horário" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="America/Sao_Paulo">America/Sao Paulo (GMT-3)</SelectItem>
                        <SelectItem value="America/New_York">America/New York (GMT-5)</SelectItem>
                        <SelectItem value="Europe/London">Europe/London (GMT+0)</SelectItem>
                        <SelectItem value="Asia/Tokyo">Asia/Tokyo (GMT+9)</SelectItem>
                      </SelectContent>
                    </Select>)} />
                  {errors.fusoHours && <p className="text-xs text-red-500 mt-1">{errors.fusoHours.message}</p>}
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-gray-700">Idioma</Label>
                  <Controller name="language" control={control} render={({ field }) => (
                    <Select onValueChange={field.onChange} value={field.value} disabled={provisioned}>
                      <SelectTrigger className={selectCls}><SelectValue placeholder="Selecione um idioma" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pt-BR">Português (Brasil)</SelectItem>
                        <SelectItem value="en-US">English (US)</SelectItem>
                        <SelectItem value="es">Español</SelectItem>
                      </SelectContent>
                    </Select>)} />
                  {errors.language && <p className="text-xs text-red-500 mt-1">{errors.language.message}</p>}
                </div>
              </div>
              {!provisioned && <div className="pt-4 border-t border-gray-100 flex justify-end">
                <Button type="submit" disabled={isSubmitting} className="px-8">{isSubmitting ? "Salvando..." : "Salvar alterações"}</Button>
              </div>}
            </form>)}
        </CardContent>
      </Card>

      <Card className="border-none shadow-sm bg-white overflow-hidden">
        <CardHeader className="border-b border-gray-100 bg-gray-50/50 pb-6 flex flex-row justify-between items-center">
          <div className="space-y-1">
            <CardTitle className="text-xl font-bold text-gray-800">Membros da Equipe</CardTitle>
            <CardDescription className="text-gray-500">
              {provisioned ? "Membros do Booking (somente leitura) e membros locais do Flow (editáveis aqui)" : "Gerencie os membros da sua equipe e suas permissões"}
            </CardDescription>
          </div>
          {["owner", "admin"].includes(myRole) && <InviteMemberDialog onInvited={loadMembers} />}
        </CardHeader>
        <CardContent className="pt-6">
          {provisioned && <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Membros marcados como <strong>Booking</strong> são sincronizados pelas permissões do Zailom Booking (somente leitura aqui). Você também pode convidar <strong>membros locais do Flow</strong>: eles existem só aqui e a sincronização do Booking não apaga esses membros.</div>}
          <div className="space-y-3">
            {members.length ? members.map((member) => (
              <div key={member.user_id} className="flex flex-col md:flex-row md:items-center justify-between p-4 rounded-xl border border-gray-100 bg-gray-50/30 gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold">
                    {member.name?.charAt(0) || "U"}
                  </div>
                  <div className="flex flex-col">
                    <p className="font-bold text-gray-800">{member.name}
                      <span className="text-[10px] bg-amber-100 text-amber-700 px-1 rounded ml-2">{ROLE_LABEL[member.role] ?? member.role}</span>
                      {member.is_booking && <span className="text-[10px] bg-blue-100 text-blue-700 px-1 rounded ml-1">Booking</span>}
                      {member.is_local && <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1 rounded ml-1">Local do Flow</span>}</p>
                    <p className="text-sm text-gray-500">{member.email}</p>
                  </div>
                </div>
                {member.is_local && member.role !== "owner" && ["owner", "admin"].includes(myRole) && (
                  <div className="flex items-center gap-3">
                    <Select value={member.local_role || member.role} disabled={busyMember === member.user_id}
                      onValueChange={(role) => changeRole(member, role)}>
                      <SelectTrigger className={`w-[150px] ${selectCls}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="admin">Administrador</SelectItem>
                        <SelectItem value="editor">Editor</SelectItem>
                        <SelectItem value="viewer">Visualizador</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button variant="ghost" size="icon" disabled={busyMember === member.user_id}
                      onClick={() => removeMember(member)} className="text-red-500 hover:text-red-600 hover:bg-red-50">
                      <Trash2Icon className="w-5 h-5" />
                    </Button>
                  </div>)}
              </div>
            )) : <div className="flex items-center justify-center py-12 border-2 border-dashed border-gray-100 rounded-xl">
              <p className="text-gray-400">Nenhum membro encontrado.</p></div>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
