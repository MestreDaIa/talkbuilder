"use client";

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import FolderIcon from "./FolderIcon";
import BotIcon from "./BotIcon";
import { useDroppable } from "@dnd-kit/core";

import { useWorkspace } from "../context/WorkspaceContext";
import { useAuth } from "../context/AuthContext";
import { botRoute, rememberBotBackRoute, workspaceRoot } from "../lib/workspaceRoutes";
import { sortByIndex } from "../lib/workspaceOrder";

export default function WorkspaceMain() {
	const navigate = useNavigate();
	const { profile, currentWorkspace } = useAuth();
	const slug = currentWorkspace?.slug ?? profile?.slug;

	const { items, activeId } = useWorkspace();

	const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
	const [currentBotId, setCurrentBotId] = useState<string | null>(null);

	// 🔥 CORREÇÃO REAL AQUI
	const currentItems = sortByIndex(
		items.filter((item) => {
			if (item.id === activeId) return true;
			return item.parentId === currentFolderId;
		}),
	);

	const { setNodeRef, isOver } = useDroppable({
		id: "GRID_ROOT_MAIN",
		data: {
			zone: "GRID",
		},
	});

	useEffect(() => {
		console.log("items atualizados", items);
	}, [items]);

	// Grade pela largura REAL da main (auto-fill/minmax), nao pela viewport:
	// com sidebar do workspace aberta + coluna de pastas + toolbar, os
	// breakpoints md/lg/xl forcavam 4-8 colunas estreitas e o texto vazava.
	// Agora cada card tem no minimo 140px e a linha quebra conforme o
	// espaco que sobra (sidebar aberta/fechada, standalone ou embed).
	return (
		<div
			ref={setNodeRef}
			className={`w-full min-w-0 max-w-full flex-1 px-0 ${isOver ? "" : ""}`}
		>
			<div
				className={`py-3 w-full ${
					items.length > 0
						? "flex flex-col w-full items-start justify-start "
						: "flex items-center w-full "
				}`}
			>
				{currentItems.length > 0 ? (
					<div className="grid w-full min-w-0 max-w-full grid-cols-[repeat(auto-fill,minmax(min(100%,140px),1fr))] gap-2 px-2 sm:gap-3">
						{currentItems.map((item) => (
							<div key={item.id} className="min-w-0 w-full max-w-full">
								{item.type === "folder" ? (
									<FolderIcon
										id={item.id}
										emojiIcon={item.emoji}
										title={item.title}
										description={item.description}
										// router={router}
										setCurrentFolderId={setCurrentFolderId}
									/>
							) : (
								<BotIcon
									id={item.id}
									emojiIcon={item.emoji}
									title={item.title}
									description={item.description}
								onClick={() => {
									setCurrentBotId(item.id);
									rememberBotBackRoute(item.id, workspaceRoot(slug));
									navigate(botRoute(slug, item.id));
								}}
								/>
							)}
							</div>
						))}
					</div>
				) : (
					<div className="text-gray-500 flex w-full flex-col justify-center  items-center">
						<p>Nenhuma pasta criada</p>
						<p>ou</p>
						<p>bot adicionado</p>
					</div>
				)}
			</div>
		</div>
	);
}
