"use client";

import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "../components/ui/dialog";

import { useCallback, useEffect, useRef, useState } from "react";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useWorkspace, WorkspaceProvider } from "../context/WorkspaceContext";
import { PlanProvider } from "../context/PlanContext";
import { isInIframe, useEmbed } from "../context/EmbedContext";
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

/**
 * Protocolo do menu no embed (Booking pai do iframe):
 * - Embedado, o Flow não mostra hambúrguer próprio nem trilho/sidebar
 *   colapsada; o botão único é do Booking.
 * - A sidebar do Flow só aparece expandida ao receber do pai
 *   { type: "zailom:expand-flow-menu" } de origem https *.zailom.com.
 * - Ao abrir, avisa o pai com { type: "zailom:flow-menu-opened" } para
 *   ele fechar/travar o popover "Expandir menus" sobre o drawer.
 * - Fechar (X único do cabeçalho, toque fora, Esc ou navegar) esconde
 *   tudo de novo e avisa o
 *   pai com { type: "zailom:flow-menu-closed" } para a origem validada
 *   (nunca "*").
 * Fora do embed (standalone) o comportamento atual não muda.
 */
function isAllowedZailomOrigin(origin: string): boolean {
	try {
		const url = new URL(origin);
		return (
			url.protocol === "https:" &&
			(url.hostname === "zailom.com" || url.hostname.endsWith(".zailom.com"))
		);
	} catch {
		return false;
	}
}

function parentOriginFromReferrer(): string | null {
	try {
		if (!document.referrer) return null;
		const origin = new URL(document.referrer).origin;
		return isAllowedZailomOrigin(origin) ? origin : null;
	} catch {
		return null;
	}
}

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
			// Embed = modo embedded (token/host) ou rodando dentro de iframe.
			const isEmbedded = mode === "embedded" || isInIframe();
		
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
			const [embedMenuOpen, setEmbedMenuOpen] = useState(false);
			const embedMenuOpenRef = useRef(false);
			const embedParentOriginRef = useRef<string | null>(null);

			const closeEmbedMenu = useCallback(() => {
				if (!embedMenuOpenRef.current) return;
				embedMenuOpenRef.current = false;
				setEmbedMenuOpen(false);
				const targetOrigin =
					embedParentOriginRef.current ?? parentOriginFromReferrer();
				if (targetOrigin && window.parent !== window) {
					window.parent.postMessage(
						{ type: "zailom:flow-menu-closed" },
						targetOrigin,
					);
				}
			}, []);

			// Só o pai (origem https *.zailom.com) expande o menu do Flow.
			useEffect(() => {
				if (!isEmbedded) return;
				function handleMessage(event: MessageEvent) {
					if (!isAllowedZailomOrigin(event.origin)) return;
					const data = event.data;
					if (!data || typeof data !== "object") return;
					if (data.type === "zailom:expand-flow-menu") {
						embedParentOriginRef.current = event.origin;
						embedMenuOpenRef.current = true;
						setEmbedMenuOpen(true);
						// Avisa o Booking para fechar e travar o popover
						// "Expandir menus" enquanto o drawer estiver aberto.
						if (window.parent !== window) {
							window.parent.postMessage(
								{ type: "zailom:flow-menu-opened" },
								event.origin,
							);
						}
					}
				}
				window.addEventListener("message", handleMessage);
				return () => window.removeEventListener("message", handleMessage);
			}, [isEmbedded]);

			useEffect(() => {
				if (!embedMenuOpen) return;
				function handleKeyDown(event: KeyboardEvent) {
					if (event.key === "Escape") closeEmbedMenu();
				}
				window.addEventListener("keydown", handleKeyDown);
				return () => window.removeEventListener("keydown", handleKeyDown);
			}, [embedMenuOpen, closeEmbedMenu]);

			// Fecha o menu mobile ao navegar (inclusive dentro do embed).
			useEffect(() => {
				setMobileMenuOpen(false);
				closeEmbedMenu();
			}, [pathname, closeEmbedMenu]);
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
					{showWorkspaceNavigation && !isEmbedded && (
						<div className="hidden min-[840px]:flex h-full min-h-0 shrink-0"><WorkspaceSidebar /></div>
					)}
					{!isEmbedded && isWorkspaceRoute && mobileMenuOpen && (
						<div className="absolute inset-0 z-50 flex min-[840px]:hidden">
							<button type="button" aria-label="Fechar menu" className="absolute inset-0 bg-black/55" onClick={() => setMobileMenuOpen(false)} />
							<div className="relative z-10 h-full min-h-0 shadow-2xl"><WorkspaceSidebar mobile onMobileClose={() => setMobileMenuOpen(false)} /></div>
						</div>
					)}
					{/* Embed: sem hambúrguer/trilho próprios. A sidebar expandida
					    (itens do workspace + pastas/bots com submenus por clique)
					    só aparece quando o Booking pede via postMessage. */}
					{isEmbedded && embedMenuOpen && (
						<div className="absolute inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="Menu do Flow">
							<button type="button" aria-label="Fechar menu do Flow" className="absolute inset-0 bg-black/55" onClick={closeEmbedMenu} />
							<div className="relative z-10 flex h-full min-h-0 w-[min(340px,88vw)] flex-col overflow-hidden bg-[#08060d] shadow-2xl">
								<div className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 px-4 text-white">
									<span className="text-sm font-semibold">Menu do Flow</span>
									<button type="button" aria-label="Fechar menu do Flow" title="Fechar menu" onClick={closeEmbedMenu} className="flex h-9 w-9 items-center justify-center rounded-lg text-white/65 transition-colors hover:bg-white/10 hover:text-white">
										<X className="h-5 w-5" />
									</button>
								</div>
								<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
									<WorkspaceSidebar mobile embeddedDrawer onMobileClose={closeEmbedMenu} />
									{showFoldersSidebar && (
										<div className="border-t border-white/10">
											<div className="px-4 pt-4 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">Pastas e bots</div>
											<div className="flex items-stretch">
												<div className="min-w-0 flex-1">
													<FoldersSidebarNavigation expanded showMenuToggle={false} />
												</div>
												{showAddControls && (
													<aside className="w-16 min-w-16 shrink-0 overflow-y-auto px-1 py-4">
														<AddOptionToolbar
															onAddFolder={() => { setAddOption("folder"); setOpenModalADD(true); }}
															onAddBot={() => { setAddOption("bot"); setOpenModalADD(true); }}
														/>
													</aside>
												)}
											</div>
										</div>
									)}
								</div>
							</div>
						</div>
					)}
										{/* Hambúrguer persistente do layout, só standalone (no embed o
					    botão único é do Booking): nunca desmonta ao fechar/minimizar
					    nem ao trocar de rota — antes ele vivia
					    dentro da sidebar de pastas, que some fora da raiz/pasta,
					    e não havia como reabrir o menu. Fica acima do overlay
					    (z-60) alternando abrir/fechar no mesmo botão. */}
					{!isEmbedded && isWorkspaceRoute && (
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
					{showFoldersSidebar && !isEmbedded && (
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
						{showFoldersSidebar && (!isEmbedded || showBreadcrumb) && (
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


