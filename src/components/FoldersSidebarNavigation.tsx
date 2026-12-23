"use client";

import { useState, type CSSProperties  } from "react";
import { useWorkspace } from "../context/WorkspaceContext";
import { ChevronDown, ChevronRight, FolderInput, Menu, X } from "lucide-react";
import MoveItemDialog from "./MoveItemDialog";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { folderRoute, botRoute, folderIdFromPath, rememberBotBackRoute, workspaceRoot } from "../lib/workspaceRoutes";
import { sortByIndex } from "../lib/workspaceOrder";

export default function FoldersSidebarNavigation({ onToggleMenu, showMenuToggle = true, compact = false, expanded = false, embedded = false, onCloseMobile }: { onToggleMenu?: () => void; showMenuToggle?: boolean; compact?: boolean; expanded?: boolean; embedded?: boolean; onCloseMobile?: () => void }) {
	const { items } = useWorkspace();
	const router = useNavigate();
	

	const [openFolders, setOpenFolders] = useState<string[]>([]);

	function toggleFolder(id: string) {
		setOpenFolders((prev) =>
			prev.includes(id) ? prev.filter((f) => f !== id) : [...prev, id],
		);
	}

	const { pathname } = useLocation();

	const currentFolderId = folderIdFromPath(pathname);

	function folderHasSelectedDescendant(folderId: string) {
		if (!currentFolderId) return false;

		let node = items.find((it) => it.id === currentFolderId);

		while (node) {
			if (node.parentId === folderId) return true;
			node = node.parentId
				? items.find((it) => it.id === node!.parentId)
				: undefined;
		}

		return false;
	}

	// 🔥 REGRA: só renderiza se tiver pasta OU bot
	const { setNodeRef } = useDroppable({
		id: "SIDEBAR_ROOT",
	});

	const hasSidebarContent = items.some(
		(item) => item.type === "folder" || item.type === "bot",
	);
	function renderTree(parentId: string | null, level = 0) {
		return sortByIndex(items.filter((i) => i.parentId === parentId && i.type))
			.map((folder) => (
				<SidebarItem
					key={folder.id}
					folder={folder}
					level={level}
					isOpen={openFolders.includes(folder.id)}
					onToggle={() => toggleFolder(folder.id)}
					renderTree={renderTree}
					currentFolderId={currentFolderId}
					childSelected={folderHasSelectedDescendant(folder.id)}
					hasChildren={items.some(
						(item) => item.parentId === folder.id && item.type,
					)}
				/>
			));
	}

	return (
		<div
			ref={setNodeRef}
			className={`${expanded ? "w-full min-w-0 max-w-none" : compact ? "w-[104px] min-w-[104px] max-w-[104px] sm:w-28 sm:min-w-28 sm:max-w-28 lg:w-32 lg:min-w-32 lg:max-w-32" : "w-[80vw] min-w-[248px] max-w-[320px] sm:w-80 sm:min-w-80 sm:max-w-80 min-[840px]:w-56 min-[840px]:min-w-56 min-[840px]:max-w-56 lg:w-64 lg:min-w-64 lg:max-w-64"} flex shrink-0 bg-gray-800 ${expanded ? "h-auto" : "h-full min-h-0"} overflow-hidden`}
			style={{ userSelect: "none" }}
		>
			<div className={`w-full min-w-0 min-h-0 flex-1 flex flex-col ${expanded || embedded ? "pt-2" : "pt-14 min-[840px]:pt-2"} px-2 pb-6 gap-2 overflow-x-hidden overflow-y-auto overscroll-contain`}>
				{/* Cabecalho do painel no celular (tipo sidebar do VS Code):
				    titulo + fechar; no desktop a coluna e fixa e nao precisa. */}
				<div className="sticky top-0 z-10 flex shrink-0 items-center justify-between bg-gray-800 pb-1 min-[840px]:hidden">
					<span className="text-xs font-semibold uppercase tracking-wide text-gray-300">Pastas e bots</span>
					{onCloseMobile && (
						<button type="button" aria-label="Fechar pastas e bots" title="Fechar" onClick={onCloseMobile} className="flex h-9 w-9 items-center justify-center rounded-md text-gray-200 hover:bg-gray-700">
							<X className="h-5 w-5" />
						</button>
					)}
				</div>
				{showMenuToggle && (
				<button type="button" onClick={onToggleMenu} title="Abrir menu Workspace" aria-label="Abrir menu Workspace" className="sticky top-0 z-10 flex min-[840px]:hidden h-8 w-full shrink-0 items-center justify-center rounded-md border border-white/10 bg-gray-900 text-gray-200 hover:bg-gray-700">
					<Menu className="h-4 w-4" />
				</button>
				)}
				{hasSidebarContent ? renderTree(null) : <p className="px-2 py-3 text-xs text-gray-300/70">Nenhuma pasta ou bot criado</p>}
			</div>
		</div>
	);
}

interface SidebarItemProps {
	folder: any;
	level: number;
	isOpen: boolean;
	onToggle: () => void;
	renderTree: (parentId: string | null, level?: number) => React.ReactNode;
	currentFolderId: string | null;
	childSelected: boolean;
	hasChildren: boolean;
}

function SidebarItem({
	folder,
	level,
	isOpen,
	onToggle,
	renderTree,
	currentFolderId,
	childSelected,
	hasChildren,
}: SidebarItemProps) {
	const router = useNavigate();
	const { profile, currentWorkspace } = useAuth();
  const slug = currentWorkspace?.slug ?? profile?.slug;
	const [moveOpen, setMoveOpen] = useState(false);

	const {
		attributes,
		listeners,
		setNodeRef: setDragRef,
		transform,
		isDragging,
	} = useDraggable({
		id: `sidebar-${folder.id}`,
		data: {
			originalId: folder.id,
			itemType: folder.type,
		},
	});

	const { setNodeRef: setDropRef, isOver } = useDroppable({
		id: `drop-sidebar-${folder.id}`,
		data: {
			originalId: folder.id,
		},
	});

	const style: CSSProperties = {
		transform: transform
			? `translate3d(${Math.min(transform.x, 0)}px, ${transform.y}px, 0)`
			: undefined,
		opacity: isDragging ? 0.5 : 1,
	};

	const isSelected = currentFolderId === folder.id;

	const containerBg = isSelected
		? "bg-gray-700"
		: childSelected
			? "bg-gray-600"
			: "bg-white";

	const titleColor =
		isSelected || childSelected ? "text-white" : "text-gray-500";

	const borderClass = isSelected ? "border border-white" : "border border-black";

	let stateClass = "";
	if (isOpen && isSelected) {
		stateClass = "bg-green-600 text-white";
	} else if (!isOpen && childSelected) {
		stateClass = "bg-green-800 text-white";
	} else if (isOpen && !isSelected) {
		stateClass = "bg-green-400 text-white";
	} else if (childSelected) {
		stateClass = "bg-yellow-500 text-black ";
	} else {
		stateClass = "bg-green-400 text-white border border-red-400";
	}

	const iconClass = `w-4 h-4 rounded-full ${stateClass} ${borderClass}`;

	return (
		<div
			ref={setDropRef}
			style={{
				paddingLeft: `${Math.min(level, 6) * 12}px`,
				display: "flex",
				flexDirection: "column",
				gap: "3px",
			}}
			className={`shrink-0 rounded-md ${isOver ? "bg-blue-400/50 relative" : ""}`}
		>
			<div
			ref={setDragRef}
				{...listeners}
				{...attributes}
				style={style}
				onClick={() => {
					if (isDragging) return;
					// Pai com submenu: clicar abre as opções (antes só a setinha
					// minúscula abria; no mobile/embed o clique no pai só navegava).
					if (hasChildren && !isOpen) onToggle();
					if (folder.type === "bot") {
						rememberBotBackRoute(folder.id, folder.parentId ? folderRoute(slug, folder.parentId) : workspaceRoot(slug));
						router(botRoute(slug, folder.id));
					} else {
						router(folderRoute(slug, folder.id));
					}
				}}
				className={`flex  items-center gap-2 px-1 py-1 rounded-lg cursor-grab active:cursor-grabbing select-none shadow-[0px_0px_5px_1px] shadow-black ${containerBg} ${
					isOver ? "ring-2 ring-blue-400" : ""
				}`}
			>
				<span>{folder.emoji || ""}</span>

				<span
					className={`min-w-0 flex-1 break-words text-left text-sm leading-snug line-clamp-2 ${titleColor}`}
					title={folder.title}
				>
					{folder.title}
				</span>
				<button
					type="button"
					aria-label={`Mover ${folder.title} para outra pasta`}
					title="Mover para..."
					className={`flex h-9 w-8 shrink-0 items-center justify-center rounded-md ${isSelected || childSelected ? "text-white/80 hover:bg-white/15" : "text-gray-500 hover:bg-gray-100"}`}
					onClick={(e) => {
						e.stopPropagation();
						setMoveOpen(true);
					}}
					onPointerDown={(e) => e.stopPropagation()}
				>
					<FolderInput className="h-4 w-4" />
				</button>
				{hasChildren ? (
					<button type="button" aria-label={isOpen ? "Fechar submenu" : "Abrir submenu"} aria-expanded={isOpen} className="flex h-9 w-7 shrink-0 items-center justify-center"
						onClick={(e) => {
							e.stopPropagation();
							onToggle();
						}}
					>
						{isOpen ? (
							<ChevronDown className={iconClass} />
						) : (
							<ChevronRight className={iconClass} />
						)}
					</button>
				) : null}
			</div>
			{isOpen && renderTree(folder.id, level + 1)}
			<MoveItemDialog itemId={folder.id} open={moveOpen} onOpenChange={setMoveOpen} />
		</div>
	);
}
