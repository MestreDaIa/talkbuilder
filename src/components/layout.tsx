"use client";

import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "../components/ui/dialog";

import { useEffect, useState } from "react";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useWorkspace, WorkspaceProvider } from "../context/WorkspaceContext";
import { PlanProvider } from "../context/PlanContext";
import { useEmbed } from "../context/EmbedContext";
import DnDProvider from "../context/DnDProvider";
import { useLocation } from "react-router-dom";
import FoldersSidebarNavigation from "./FoldersSidebarNavigation";
import WorkspaceSidebar from "./WorkspaceSidebar";
import AddOptionToolbar from "./AddOptionToolbar";
import Breadcrumb from "./Breadcrumb";
import Header from "./Header";
import { Menu, X } from "lucide-react";
import { Toaster } from "./ui/toaster";
import { folderIdFromPath } from "../lib/workspaceRoutes";
import { nextIndexFor } from "../lib/workspaceOrder";

export default function WorkspaceLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<WorkspaceProvider>
			<PlanProvider>
				<DnDProvider>
					<WorkspaceLayoutContent>{children}</WorkspaceLayoutContent>
				</DnDProvider>
			</PlanProvider>
		</WorkspaceProvider>
	);
}

function WorkspaceLayoutContent({ children }: { children: React.ReactNode }) {
			const { items, setItems } = useWorkspace();
			const { flags, mode } = useEmbed();
		
			const { pathname } = useLocation();

			const isBotEditor = /\/workspace\/bot\//.test(pathname);

			const isWorkspaceRoot = /^\/[^/]+\/workspace\/?$/.test(pathname) || pathname === "/";
			const isWorkspaceRoute = /\/workspace(?:\/|$)/.test(pathname);
			const showWorkspaceNavigation = !isBotEditor && isWorkspaceRoute;
			const isFolderRoute = /\/workspace\/folder\//.test(pathname);

			// No modo embedded, escondemos a navegação institucional (breadcrumb com seletor
			// de workspace e header) e mostramos só a área de trabalho dos flows.
			const showBreadcrumb = !isBotEditor && isFolderRoute;

			const showFoldersSidebar = !isBotEditor && (isWorkspaceRoot || isFolderRoute);
			const showAddControls = !isBotEditor && (isWorkspaceRoot || isFolderRoute);
		
			const [openModalADD, setOpenModalADD] = useState(false);
			const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
			// Fecha o menu mobile ao navegar (inclusive dentro do embed).
			useEffect(() => { setMobileMenuOpen(false); }, [pathname]);
			const [addOption, setAddOption] = useState<"folder" | "bot">("folder");
		
			const [folderName, setFolderName] = useState("");
			const [folderDescription, setFolderDescription] = useState("");
		
			const [botName, setBotName] = useState("");
			const [botDescription, setBotDescription] = useState("");
		
			const currentFolderId = folderIdFromPath(pathname);
		
			const defaultFolderEmoji = "📁";
			const defaultBotEmoji = "🤖";
		
			const folderEmojis = ["📁", "📂", "🗂️", "🗃️", "🧾"];
			const botEmojis = ["🤖", "🦾", "🧠", "🛰️", "🛠️"];
		
			const [folderEmoji, setFolderEmoji] = useState<string>(defaultFolderEmoji);
			const [botEmoji, setBotEmoji] = useState<string>(defaultBotEmoji);
		
		
			function createFolder() {
				if (!folderName.trim()) return;
				
				const newFolder = {
					id: crypto.randomUUID(),
					type: "folder" as const,
					indexItem: nextIndexFor(items, currentFolderId),
					title: folderName,
					description: folderDescription,
					emoji: folderEmoji,
					parentId: currentFolderId,
				};

				setItems((prev) => [...prev, newFolder]);
		
				setFolderName("");
				setFolderDescription("");
				setOpenModalADD(false);
				setFolderEmoji(defaultFolderEmoji);
			}
		
			function createBot() {
				if (!botName.trim()) return;
				
				const newBot = {
					id: crypto.randomUUID(),
					type: "bot" as const,
					indexItem: nextIndexFor(items, currentFolderId),
					emoji: botEmoji,
					title: botName,
					description: botDescription,
					parentId: currentFolderId,
				};

				setItems((prev) => [...prev, newBot]);
		
				setBotName("");
				setBotDescription("");
				setOpenModalADD(false);
				setBotEmoji(defaultBotEmoji);
			}
		
			return (
				<div
					className="flex flex-col h-svh relative overflow-y-hidden"
					data-embed-mode={mode}
				>
				{!isBotEditor && <Header />}
					<div className="flex-1 flex relative overflow-hidden">
					{showWorkspaceNavigation && (
						<div className="hidden min-[840px]:flex h-full min-h-0 shrink-0"><WorkspaceSidebar /></div>
					)}
					{isWorkspaceRoute && mobileMenuOpen && (
						<div className="absolute inset-0 z-50 flex min-[840px]:hidden">
							<button type="button" aria-label="Fechar menu" className="absolute inset-0 bg-black/55" onClick={() => setMobileMenuOpen(false)} />
							<div className="relative z-10 h-full min-h-0 shadow-2xl"><WorkspaceSidebar mobile onMobileClose={() => setMobileMenuOpen(false)} /></div>
						</div>
					)}
										{/* Hambúrguer persistente do layout (mobile/embed): nunca desmonta
					    ao fechar/minimizar nem ao trocar de rota — antes ele vivia
					    dentro da sidebar de pastas, que some fora da raiz/pasta,
					    e não havia como reabrir o menu. Fica acima do overlay
					    (z-60) alternando abrir/fechar no mesmo botão. */}
					{isWorkspaceRoute && (
						<button
							type="button"
							aria-label={mobileMenuOpen ? "Fechar menu Workspace" : "Abrir menu Workspace"}
							aria-expanded={mobileMenuOpen}
							title={mobileMenuOpen ? "Fechar menu" : "Abrir menu"}
							onClick={() => setMobileMenuOpen((open) => !open)}
							className="absolute left-3 top-3 z-[60] flex h-10 w-10 items-center justify-center rounded-lg border border-white/15 bg-[#08060d] text-white shadow-lg min-[840px]:hidden"
						>
							{mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
						</button>
					)}
					{showFoldersSidebar && (
						<>
							<FoldersSidebarNavigation showMenuToggle={false} onToggleMenu={() => setMobileMenuOpen((open) => !open)} />
							{showAddControls && <aside className="w-16 min-w-16 sm:w-24 sm:min-w-24 md:w-32 md:min-w-32 shrink-0 h-full overflow-y-auto px-1 sm:px-2 py-8 sm:py-16">
								<AddOptionToolbar
									onAddFolder={() => { setAddOption("folder"); setOpenModalADD(true); }}
									onAddBot={() => { setAddOption("bot"); setOpenModalADD(true); }}
								/>
							</aside>}
						</>
					)}
					<main className="flex flex-1 min-w-0 flex-col overflow-hidden">
						{showFoldersSidebar && (
							<div className="flex h-[53px] min-h-[53px] shrink-0 items-center overflow-hidden border-b border-white/10 px-3 py-[3px]">
								{showBreadcrumb && <div className="min-w-0 flex-1 overflow-hidden animate-in fade-in slide-in-from-top-1 duration-200"><Breadcrumb /></div>}
							</div>
						)}
						<div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
						<Toaster />
				</main>
				</div>

					<Dialog open={openModalADD} onOpenChange={setOpenModalADD}>
						<DialogContent>
							{addOption === "folder" && (
								<>
									<DialogHeader>
										<DialogTitle>Adicionar Nova Pasta</DialogTitle>
									</DialogHeader>
		
									{/* SELETOR DE EMOJI (PASTA) */}
									<div className="mb-2 flex items-center gap-2">
										<DropdownMenu.Root>
											<DropdownMenu.Trigger asChild>
												<button className="px-3 py-2 rounded-md border flex items-center gap-2">
													<span className="text-xl">{folderEmoji}</span>
													<span className="text-sm">Selecionar emoji</span>
												</button>
											</DropdownMenu.Trigger>
		
											<DropdownMenu.Content
												sideOffset={6}
												className="p-2 bg-white rounded-md shadow-md"
											>
												{folderEmojis.map((emo) => (
													<DropdownMenu.Item
														key={emo}
														className="p-1 rounded-md hover:bg-gray-100"
														onSelect={() => setFolderEmoji(emo)}
													>
														<button className="w-full text-left">{emo}</button>
													</DropdownMenu.Item>
												))}
											</DropdownMenu.Content>
										</DropdownMenu.Root>
		
										{/* input do nome da pasta com preview do emoji */}
										<div className="flex-1">
											<div className="flex items-center gap-2">
												<span className="text-2xl">{folderEmoji}</span>
												<input
													placeholder="Nome da pasta"
													value={folderName}
													onChange={(e) => setFolderName(e.target.value)}
													className="border p-2 rounded-md w-full"
												/>
											</div>
										</div>
									</div>
		
									<input
										placeholder="Descrição"
										value={folderDescription}
										onChange={(e) => setFolderDescription(e.target.value)}
										className="border p-2 rounded-md w-full mt-2"
									/>
		
									<button
										type="button"
										onClick={(e) => {
											e.preventDefault();
											createFolder();
										}}
										className="bg-blue-500 text-white p-2 rounded-md mt-2"
									>
										Criar pasta
									</button>
								</>
							)}
		
							{addOption === "bot" && (
								<>
									<DialogHeader>
										<DialogTitle>Adicionar Novo Bot</DialogTitle>
									</DialogHeader>
		
									{/* SELETOR DE EMOJI (BOT) */}
									<div className="mb-2 flex items-center gap-2">
										<DropdownMenu.Root>
											<DropdownMenu.Trigger asChild>
												<button className="px-3 py-2 rounded-md border flex items-center gap-2">
													<span className="text-xl">{botEmoji}</span>
													<span className="text-sm">Selecionar emoji</span>
												</button>
											</DropdownMenu.Trigger>
		
											<DropdownMenu.Content
												sideOffset={6}
												className="p-2 bg-white rounded-md shadow-md"
											>
												{botEmojis.map((emo) => (
													<DropdownMenu.Item
														key={emo}
														className="p-1 rounded-md hover:bg-gray-100"
														onSelect={() => setBotEmoji(emo)}
													>
														<button className="w-full text-left">{emo}</button>
													</DropdownMenu.Item>
												))}
											</DropdownMenu.Content>
										</DropdownMenu.Root>
		
										{/* input do nome do bot com preview do emoji */}
										<div className="flex-1">
											<div className="flex items-center gap-2">
												<span className="text-2xl">{botEmoji}</span>
												<input
													placeholder="Nome do bot"
													value={botName}
													onChange={(e) => setBotName(e.target.value)}
													className="border p-2 rounded-md w-full"
												/>
											</div>
										</div>
									</div>
		
									<input
										placeholder="Descrição"
										value={botDescription}
										onChange={(e) => setBotDescription(e.target.value)}
										className="border p-2 rounded-md w-full mt-2"
									/>
		
									<button
										type="button"
										onClick={(e) => {
											e.preventDefault();
											createBot();
										}}
										className="bg-blue-500 text-white p-2 rounded-md mt-2"
									>
										Criar bot
									</button>
								</>
							)}
						</DialogContent>
					</Dialog>
				</div>
			);
		}


