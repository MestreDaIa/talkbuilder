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
    setMembers((prev) => prev.map((m) => m.user_id === member.user_id ? { ...m, role } : m));
    toast({ title: "Papel atualizado", description: `${member.name} agora é ${ROLE_LABEL[role]}.` });
  }
  async function removeMember(member: any) {
    if (!window.confirm(`Remover ${member.name} deste workspace?`)) return;
    setBusyMember(member.user_id);
    const { error } = await getSupabase().rpc("remove_workspace_member",
      { p_workspace_id: currentWorkspace.id, p_user_id: member.user_id });
    setBusyMember(null);
    if (error) { toast({ title: "Não foi possível remover", description: error.message, variant: "destructive" }); return; }
    setMembers((prev) => prev.filter((m) => m.user_id !== member.user_id));
    toast({ title: "Membro removido" });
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
              {provisioned ? "Membros sincronizados pelo Zailom Booking (somente leitura)" : "Gerencie os membros da sua equipe e suas permissões"}
            </CardDescription>
          </div>
          {!provisioned && <InviteMemberDialog onInvited={loadMembers} />}
        </CardHeader>
        <CardContent className="pt-6">
          {provisioned && <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{BOOKING_MANAGED_MSG} Convites e papéis são definidos no Booking.</div>}
          <div className="space-y-3">
            {members.length ? members.map((member) => (
              <div key={member.user_id} className="flex flex-col md:flex-row md:items-center justify-between p-4 rounded-xl border border-gray-100 bg-gray-50/30 gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold">
                    {member.name?.charAt(0) || "U"}
                  </div>
                  <div className="flex flex-col">
                    <p className="font-bold text-gray-800">{member.name}
                      <span className="text-[10px] bg-amber-100 text-amber-700 px-1 rounded ml-2">{ROLE_LABEL[member.role] ?? member.role}</span></p>
                    <p className="text-sm text-gray-500">{member.email}</p>
                  </div>
                </div>
                {!provisioned && member.role !== "owner" && (
                  <div className="flex items-center gap-3">
                    <Select value={member.role} disabled={busyMember === member.user_id}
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
