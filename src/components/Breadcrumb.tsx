import { ArrowLeft } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useWorkspace } from "../context/WorkspaceContext";
import { useAuth } from "../context/AuthContext";
import { folderRoute, folderIdFromPath, workspaceRoot } from "../lib/workspaceRoutes";
import type { WorkspaceItemType } from "../types/workspace/workspaceTypes";

export default function Breadcrumb() {
  const { items } = useWorkspace();
  const router = useNavigate();
  const { pathname } = useLocation();
  const { profile, currentWorkspace } = useAuth();
  const slug = currentWorkspace?.slug ?? profile?.slug;

  const folderId = folderIdFromPath(pathname);

  function buildPath() {
    if (!folderId) return [];

    const path: WorkspaceItemType[] = [];
    let current: WorkspaceItemType | undefined = items.find(
      (item) => item.id === folderId
    );

    while (current) {
      path.unshift(current);
      const parentId = current.parentId;
      if (!parentId) break;
      current = items.find((item) => item.id === parentId);
    }

    return path;
  }

  const path = buildPath();

  function handleBack() {
    if (!folderId) return;
    const current = items.find((i) => i.id === folderId);
    const parentId = current?.parentId;
    if (!parentId) {
      router(workspaceRoot(slug));
      return;
    }
    return router(folderRoute(slug, parentId));
  }

  return (
    <div className="flex h-full min-w-0 w-full items-center gap-1 overflow-hidden">
      {folderId && (
        <button className="z-10 mx-[3px] shrink-0 flex items-center justify-center" onClick={handleBack} title="Voltar uma pasta" aria-label="Voltar uma pasta">
          <ArrowLeft className="w-7 h-7 rounded-lg border p-1 text-white bg-gray-500/50 shadow-black shadow-[2px_3px_6px_-1px]" />
        </button>
      )}
      <div className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm overflow-y-hidden whitespace-nowrap [scrollbar-width:thin]">
      {path.map((folder) => (
        <div
          className="flex shrink-0 items-center justify-center relative text-gray-500 font-semibold cursor-pointer whitespace-nowrap"
          key={folder.id}
          onClick={() => router(folderRoute(slug, folder.id))}
        >
          <p
            className={`flex items-center mx-2 justify-center whitespace-nowrap ${
              folder.id === folderId ? "font-bold text-green-400" : ""
            }`}
          >
            {folder.emoji} {folder.title}
          </p>
          <p
            className={`${
              folder.id === folderId
                ? "hidden"
                : "flex justify-center items-center"
            }`}
          >
            /
          </p>
        </div>
      ))}
      </div>
    </div>
  );
}
