"use client";

import { useEffect, useState } from "react";
import { Activity, AlertTriangle, Boxes, BookOpen, ChevronLeft, ChevronRight, Home, LogOut, Plug, Settings2, UserRound } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { configsRoute, perfilRoute, workspaceRoot } from "../lib/workspaceRoutes";
import { useEmbed } from "../context/EmbedContext";
import { getSupabase } from "../lib/supabaseClient";

function publicWorkspaceName(name?: string | null, slug?: string | null): string {
  const cleaned = String(name ?? "").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "").replace(/\s+/g, " ").trim().replace(/\s*Workspace$/i, "").trim();
  if (cleaned) return cleaned;
  const fromSlug = String(slug ?? "").replace(/^flow-/, "").split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return fromSlug || "Meu workspace";
}

export default function WorkspaceSidebar({ mobile = false, onMobileClose, embeddedDrawer = false }: { mobile?: boolean; onMobileClose?: () => void; embeddedDrawer?: boolean }) {
  const { flags } = useEmbed();
  const [collapsed, setCollapsed] = useState(false);
  const { profile, currentWorkspace, signOut, user } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const slug = currentWorkspace?.slug ?? profile?.slug;
  const [problemCount, setProblemCount] = useState(0);
  const isCollapsed = mobile ? false : collapsed;

  useEffect(() => {
    if (!currentWorkspace?.id) {
      setProblemCount(0);
      return;
    }

    const supabase = getSupabase();
    const loadProblemCount = async () => {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count, error } = await supabase
        .from("flow_runtime_logs")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", currentWorkspace.id)
        .is("resolved_at", null)
        .gte("created_at", since);
      if (!error) setProblemCount(count ?? 0);
    };

    void loadProblemCount();

    const channel = supabase
      .channel(`workspace-sidebar-logs-${currentWorkspace.id}-${crypto.randomUUID()}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "flow_runtime_logs",
        filter: `workspace_id=eq.${currentWorkspace.id}`,
      }, () => {
        setProblemCount((value) => value + 1);
      })
      .subscribe();

    return () => { void supabase.removeChannel(channel); };
  }, [currentWorkspace?.id]);

  const items = [
    { label: "Visão geral", icon: Home, path: slug ? `/${slug}/workspace/overview` : "/" },
    { label: "Fluxos", icon: Boxes, path: workspaceRoot(slug) },
    { label: "Execuções", icon: Activity, path: slug ? `/${slug}/workspace/executions` : "/" },
    { label: "Logs", icon: AlertTriangle, path: slug ? `/${slug}/workspace/logs` : "/", badge: problemCount },
    { label: "Integrações", icon: Plug, path: slug ? `/${slug}/workspace/integrations` : "/" },
    { label: "Templates", icon: BookOpen, path: slug ? `/${slug}/workspace/templates` : "/" },
  ];

  const isActive = (path: string, label: string) => {
    if (label === "Fluxos") return /^\/[^/]+\/workspace(?:\/folder\/[^/]+)?\/?$/.test(pathname);
    return pathname === path;
  };

  async function handleLogout() {
    await signOut();
    navigate("/");
  }

  return (
    <aside className={`${embeddedDrawer ? "w-full" : mobile ? "w-[220px] max-w-[78vw]" : isCollapsed ? "w-[64px]" : "w-[220px]"} shrink-0 border-r border-white/10 bg-[#08060d] text-white ${embeddedDrawer ? "h-auto" : "h-full min-h-0"} flex flex-col overflow-hidden transition-[width] duration-200`}>
      <div className={`flex items-center border-b border-white/10 h-[72px] ${isCollapsed ? "justify-center px-2" : "justify-between px-4"} ${mobile && !embeddedDrawer ? "pl-14" : ""}`}>
        {!isCollapsed && (
          <div className="min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">Workspace</div>
            <div className="mt-1 truncate text-sm font-semibold">{publicWorkspaceName(currentWorkspace?.name ?? profile?.display_name, slug)}</div>
          </div>
        )}
        {/* No drawer embedado quem fecha é o X único do cabeçalho
            "Menu do Flow" (layout.tsx); aqui não renderiza outro X. */}
        {!embeddedDrawer && (
          <button
            type="button"
            onClick={() => mobile ? onMobileClose?.() : setCollapsed((value) => !value)}
            title={mobile ? "Fechar menu" : isCollapsed ? "Expandir sidebar" : "Recolher sidebar"}
            className="h-9 w-9 shrink-0 rounded-lg flex items-center justify-center text-white/65 hover:bg-white/10 hover:text-white transition-colors"
          >
            {mobile ? <ChevronLeft className="h-5 w-5" /> : isCollapsed ? <ChevronRight className="h-5 w-5" /> : <ChevronLeft className="h-5 w-5" />}
          </button>
        )}
      </div>

      <nav className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-1">
        {items.map(({ label, icon: Icon, path }) => (
          <button
            key={label}
            type="button"
            onClick={() => { navigate(path); if (mobile) onMobileClose?.(); }}
            title={isCollapsed ? label : undefined}
            className={`relative w-full flex items-center rounded-lg py-2.5 text-sm transition-colors ${isCollapsed ? "justify-center px-0" : "gap-3 px-3 text-left"} ${
              isActive(path, label)
                ? "bg-white/10 text-white"
                : "text-white/60 hover:bg-white/5 hover:text-white"
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {!isCollapsed && <span>{label}</span>}
            {label === "Logs" && problemCount > 0 && (
              <span className={`ml-auto min-w-5 rounded-full bg-destructive px-1.5 py-0.5 text-center text-[10px] font-bold text-white ${isCollapsed ? "absolute -right-1 -top-1" : ""}`}>
                {problemCount > 99 ? "99+" : problemCount}
              </span>
            )}
          </button>
        ))}
      </nav>

      <div className="shrink-0 border-t border-white/10 p-3 space-y-1">
        {flags.showProfile && (
          <button
            type="button"
            onClick={() => { navigate(perfilRoute(slug)); if (mobile) onMobileClose?.(); }}
            title={isCollapsed ? "Perfil" : undefined}
            className={`w-full flex items-center rounded-lg py-2.5 text-sm text-white/65 hover:bg-white/5 hover:text-white transition-colors ${isCollapsed ? "justify-center px-0" : "gap-3 px-3 text-left"}`}
          >
            <UserRound className="h-4 w-4 shrink-0" />
            {!isCollapsed && <span>Perfil</span>}
          </button>
        )}

        <button
          type="button"
          onClick={() => { navigate(configsRoute(slug)); if (mobile) onMobileClose?.(); }}
          title={isCollapsed ? "Configurações" : undefined}
          className={`w-full flex items-center rounded-lg py-2.5 text-sm text-white/65 hover:bg-white/5 hover:text-white transition-colors ${isCollapsed ? "justify-center px-0" : "gap-3 px-3 text-left"}`}
        >
          <Settings2 className="h-4 w-4 shrink-0" />
          {!isCollapsed && <span>Configurações</span>}
        </button>

        {flags.allowLogout && user && (
          <button
            type="button"
            onClick={handleLogout}
            title={isCollapsed ? "Sair" : undefined}
            className={`w-full flex items-center rounded-lg py-2.5 text-sm text-white/65 hover:bg-white/5 hover:text-white transition-colors ${isCollapsed ? "justify-center px-0" : "gap-3 px-3 text-left"}`}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!isCollapsed && <span>Sair</span>}
          </button>
        )}
      </div>
    </aside>
  );
}
