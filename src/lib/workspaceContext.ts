import { getSupabase } from "./supabaseClient";

export interface WorkspaceContext {
  provisioned: boolean;
  workspace: { id: string; name: string; slug?: string; timezone: string; language: string; role?: string };
  company: { name: string; cnpj: string; email: string; phone: string; address: string; sector: string; website: string; logo_url: string | null };
}
export const BOOKING_MANAGED_MSG = "Gerenciado pelo Zailom Booking — altere estes dados no Booking; aqui é somente leitura.";
export function cleanWorkspaceName(name?: string | null, slug?: string | null): string {
  const cleaned = String(name ?? "")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "")
    .replace(/\s+Workspace$/i, "").replace(/\s+/g, " ").trim();
  if (cleaned && cleaned.toLowerCase() !== "workspace") return cleaned;
  const fromSlug = String(slug ?? "").replace(/^flow-/, "").split("-").filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return fromSlug || "Empresa";
}
const emptyCompany = { name: "", cnpj: "", email: "", phone: "", address: "", sector: "", website: "", logo_url: null as string | null };

/** Contexto real do workspace atual (provisionado = vínculo Booking no servidor). */
export async function fetchWorkspaceContext(workspace: any, profile?: any): Promise<WorkspaceContext> {
  const fallback: WorkspaceContext = {
    provisioned: Boolean(profile?.embed_company_id || profile?.embed_source === "booking"),
    workspace: { id: workspace?.id ?? "", name: cleanWorkspaceName(workspace?.name, workspace?.slug), slug: workspace?.slug, timezone: "America/Sao_Paulo", language: "pt-BR", role: workspace?.role },
    company: { ...emptyCompany, name: cleanWorkspaceName(workspace?.name, workspace?.slug) },
  };
  if (!workspace?.id) return fallback;
  const { data, error } = await getSupabase().rpc("get_workspace_context", { p_workspace_id: workspace.id });
  if (error || !data) return fallback;
  const d: any = data;
  return {
    provisioned: Boolean(d.provisioned),
    workspace: {
      id: d.workspace?.id ?? workspace.id, name: cleanWorkspaceName(d.workspace?.name ?? workspace.name, d.workspace?.slug ?? workspace.slug), slug: d.workspace?.slug ?? workspace.slug,
      timezone: d.workspace?.timezone || "America/Sao_Paulo", language: d.workspace?.language || "pt-BR", role: d.workspace?.role ?? workspace.role,
    },
    company: { ...emptyCompany, ...(d.company ?? {}), name: cleanWorkspaceName(d.company?.name || d.workspace?.name || workspace.name, d.workspace?.slug ?? workspace.slug) },
  };
}
