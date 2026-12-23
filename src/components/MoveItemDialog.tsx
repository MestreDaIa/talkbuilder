"use client";

import { useMemo, useState } from "react";
import { Check, FolderInput, Home } from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "../context/WorkspaceContext";
import { nextIndexFor, sortByIndex } from "../lib/workspaceOrder";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "./ui/dialog";
import { Button } from "./ui/button";

/**
 * Mover pasta/bot por toque (celular/embed), sem depender de drag-and-drop.
 * Mesma regra do DnDProvider: destino é a raiz ou uma pasta, nunca o
 * próprio item nem um descendente dele; entra no fim do destino.
 */
export default function MoveItemDialog({
	itemId,
	open,
	onOpenChange,
}: {
	itemId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { items, setItems } = useWorkspace();
	const [moving, setMoving] = useState(false);
	const item = items.find((i) => i.id === itemId);

	const destinations = useMemo(() => {
		if (!item) return [];
		const blocked = new Set<string>([item.id]);
		let added = true;
		while (added) {
			added = false;
			for (const it of items) {
				if (it.parentId && blocked.has(it.parentId) && !blocked.has(it.id)) {
					blocked.add(it.id);
					added = true;
				}
			}
		}
		// Árvore de pastas com profundidade, para o destino ser legível.
		const rows: { id: string | null; title: string; emoji: string; level: number }[] = [
			{ id: null, title: "Raiz (início)", emoji: "🏠", level: 0 },
		];
		const walk = (parentId: string | null, level: number) => {
			for (const folder of sortByIndex(
				items.filter((i) => i.type === "folder" && i.parentId === parentId),
			)) {
				if (blocked.has(folder.id)) continue;
				rows.push({
					id: folder.id,
					title: folder.title,
					emoji: folder.emoji || "📁",
					level,
				});
				walk(folder.id, level + 1);
			}
		};
		walk(null, 0);
		return rows;
	}, [items, item]);

	function moveTo(destinationId: string | null) {
		if (!item || moving || item.parentId === destinationId) return;
		setMoving(true);
		setItems((prev) => {
			const current = prev.find((i) => i.id === itemId);
			if (!current || current.parentId === destinationId) return prev;
			// Revalida descendente contra o estado atual.
			let node = destinationId
				? prev.find((i) => i.id === destinationId)
				: undefined;
			while (node) {
				if (node.id === itemId) return prev;
				node = node.parentId
					? prev.find((i) => i.id === node!.parentId)
					: undefined;
			}
			return prev.map((i) =>
				i.id === itemId
					? { ...i, parentId: destinationId, indexItem: nextIndexFor(prev, destinationId) }
					: i,
			);
		});
		const dest = destinations.find((d) => d.id === destinationId);
		toast.success(`"${item.title}" movido para ${dest?.title ?? "Raiz"}`);
		setMoving(false);
		onOpenChange(false);
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[85svh] w-[calc(100vw-2rem)] max-w-md overflow-hidden">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<FolderInput className="h-5 w-5 shrink-0" />
						<span className="min-w-0 break-words">
							Mover {item?.type === "bot" ? "bot" : "pasta"} “{item?.title}”
						</span>
					</DialogTitle>
					<DialogDescription>
						Toque no destino. Não precisa arrastar.
					</DialogDescription>
				</DialogHeader>
				<div className="max-h-[50svh] overflow-y-auto overscroll-contain rounded-lg border">
					{destinations.map((dest) => {
						const isCurrent = item?.parentId === dest.id;
						return (
							<button
								key={dest.id ?? "root"}
								type="button"
								disabled={isCurrent || moving}
								onClick={() => moveTo(dest.id)}
								className="flex min-h-12 w-full items-center gap-2 border-b px-3 py-2 text-left last:border-b-0 enabled:hover:bg-gray-100 disabled:cursor-default disabled:opacity-60"
								style={{ paddingLeft: `${12 + Math.min(dest.level, 5) * 16}px` }}
							>
								{dest.id === null ? (
									<Home className="h-4 w-4 shrink-0" />
								) : (
									<span className="shrink-0">{dest.emoji}</span>
								)}
								<span className="min-w-0 flex-1 break-words text-sm font-medium">
									{dest.title}
								</span>
								{isCurrent && (
									<span className="flex shrink-0 items-center gap-1 text-xs text-green-600">
										<Check className="h-4 w-4" /> atual
									</span>
								)}
							</button>
						);
					})}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						Cancelar
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
