import { Switch } from "@cline/ui";
import { Pin } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { desktopClient } from "@/lib/desktop-client";
import { PageFrame } from "../page-layout";

/** Mirrors the sidecar memory view (sidecar/memory-service.ts). */
export interface MemoryNote {
	id: string;
	text: string;
	saved_at: number;
	source: "told" | "inferred";
	kind: string;
	pinned: boolean;
}
interface Book {
	items: MemoryNote[];
	corrupt: boolean;
	message?: string;
}
export interface MemoryView {
	enabled: boolean;
	about: Book;
	projects: { key: string; label: string; items: MemoryNote[]; corrupt?: boolean; message?: string }[];
	inUse: { used: number; total: number };
}

type Scope = { scope: "global" } | { scope: "project"; workspace: string };

export function ageText(savedAt: number, now = Date.now()): string {
	const days = Math.max(0, Math.floor((now - savedAt) / 86_400_000));
	if (days < 1) return "today";
	if (days < 60) return `${days} day${days === 1 ? "" : "s"} ago`;
	return `${Math.floor(days / 30)} months ago`;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function MemorySettings() {
	const [view, setView] = useState<MemoryView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [note, setNote] = useState<{ text: string; undo?: { scope: Scope; undo: unknown } } | null>(null);
	const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
	const [confirmClear, setConfirmClear] = useState(false);

	const refresh = useCallback(async () => {
		try {
			setView(await desktopClient.invoke<MemoryView>("memory_get", {}));
			setError(null);
		} catch (e) {
			setError(errorText(e));
		}
	}, []);
	useEffect(() => {
		void refresh();
	}, [refresh]);

	const act = async (fn: () => Promise<void>) => {
		try {
			await fn();
			await refresh();
		} catch (e) {
			setError(errorText(e));
		}
	};

	const onDelete = (n: MemoryNote, scope: Scope) =>
		act(async () => {
			const r = await desktopClient.invoke<{ ok: boolean; note?: string; reason?: string; undo?: unknown }>(
				"memory_delete",
				{ ...scope, id: n.id },
			);
			setNote(r.ok ? { text: r.note ?? "Deleted.", undo: { scope, undo: r.undo } } : { text: `Not deleted: ${r.reason ?? "unknown"}` });
		});

	const onSave = (scope: Scope) =>
		act(async () => {
			if (!editing) return;
			const r = await desktopClient.invoke<{ ok: boolean; reason?: string }>("memory_update", {
				...scope,
				id: editing.id,
				text: editing.text,
			});
			setNote(r.ok ? { text: "Saved." } : { text: `Not saved: ${r.reason ?? "unknown"}` });
			if (r.ok) setEditing(null);
		});

	const onPin = (n: MemoryNote, scope: Scope) =>
		act(async () => {
			const r = await desktopClient.invoke<{ ok?: boolean; reason?: string }>("memory_pin", {
				...scope,
				id: n.id,
				pinned: !n.pinned,
			});
			if (r?.ok === false) setNote({ text: `Not changed: ${r.reason ?? "unknown"}` });
		});

	const onExport = () =>
		act(async () => {
			const r = await desktopClient.invoke<{ text: string }>("memory_export", {});
			const url = URL.createObjectURL(new Blob([r.text], { type: "text/plain" }));
			const a = document.createElement("a");
			a.href = url;
			a.download = "rogue-agent-memory.txt";
			a.click();
			URL.revokeObjectURL(url);
		});

	const row = (n: MemoryNote, scope: Scope) => (
		<li key={n.id} className="flex flex-col gap-1 py-2">
			{editing?.id === n.id ? (
				<div className="flex items-center gap-2">
					<input
						aria-label="Edit note"
						className="min-h-8 flex-1 rounded-md border bg-background px-2 text-sm"
						maxLength={300}
						onChange={(e) => setEditing({ id: n.id, text: e.target.value })}
						value={editing.text}
					/>
					<Button className="min-h-8" onClick={() => void onSave(scope)} size="sm" type="button">
						Save
					</Button>
					<Button className="min-h-8" onClick={() => setEditing(null)} size="sm" type="button" variant="ghost">
						Cancel
					</Button>
				</div>
			) : (
				<>
					<p className="text-sm text-foreground">
						{n.pinned ? (
							<Pin
								aria-hidden="true"
								className="mr-1 inline size-3.5 align-text-bottom text-muted-foreground"
							/>
						) : null}
						{n.text}
					</p>
					<p className="text-xs text-muted-foreground">
						{n.source === "told" ? "You told it" : "It worked this out"} · saved {ageText(n.saved_at)}
					</p>
					<div className="flex gap-1">
						<Button aria-label={`Edit ${n.text}`} className="min-h-8" onClick={() => setEditing({ id: n.id, text: n.text })} size="sm" type="button" variant="ghost">
							Edit
						</Button>
						<Button aria-label={`${n.pinned ? "Unpin" : "Pin"} ${n.text}`} className="min-h-8" onClick={() => void onPin(n, scope)} size="sm" type="button" variant="ghost">
							{n.pinned ? "Unpin" : "Pin"}
						</Button>
						<Button aria-label={`Delete ${n.text}`} className="min-h-8" onClick={() => void onDelete(n, scope)} size="sm" type="button" variant="ghost">
							Delete
						</Button>
					</div>
				</>
			)}
		</li>
	);

	const book = (title: string, b: Book, scope: Scope) => (
		<section className="flex flex-col gap-1" key={title}>
			<p className="text-sm font-semibold text-foreground">{title}</p>
			{b.corrupt ? (
				<p className="text-xs text-destructive" role="alert">
					{b.message ?? "This memory file is damaged."} It was left as it is and not used.
				</p>
			) : b.items.length === 0 ? (
				<p className="text-xs text-muted-foreground">Nothing saved here yet.</p>
			) : (
				<ul className="divide-y">{b.items.map((n) => row(n, scope))}</ul>
			)}
		</section>
	);

	return (
		<PageFrame>
		<div className="flex max-w-2xl flex-col gap-4" data-testid="memory-settings">
			<div className="flex items-start justify-between gap-3">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<p className="text-base font-semibold text-foreground">Memory</p>
					<p className="text-sm text-muted-foreground">
						Short notes the agent keeps between chats, stored only on this PC. You can fix or delete any of them. Turn on Temporary chat from New chat to keep one chat out of memory.
					</p>
					{view ? (
						<p className="text-xs text-muted-foreground" role="status">
							{view.inUse.used} of {view.inUse.total} in use
							{view.inUse.used < view.inUse.total
								? ". The rest are kept but not shown to the agent. Pinned notes are chosen first, then ones you told it, then ones it worked out, newest first."
								: ""}
						</p>
					) : null}
				</div>
				<span className="shrink-0">
					<Switch
						aria-label="Memory on"
						checked={view?.enabled ?? false}
						disabled={view === null}
						onCheckedChange={(on) =>
							void act(async () => {
								await desktopClient.invoke("memory_set_enabled", { enabled: on });
							})
						}
					/>
				</span>
			</div>

			{error ? (
				<p className="text-xs text-destructive" role="alert">
					Could not read memory: {error}
				</p>
			) : null}

			{note ? (
				<p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
					{note.text}
					{note.undo ? (
						<Button
							className="min-h-8"
							onClick={() =>
								void act(async () => {
									const r = await desktopClient.invoke<{ ok?: boolean; reason?: string }>("memory_undo", {
										...note.undo?.scope,
										undo: note.undo?.undo,
									});
									setNote(r?.ok === false ? { text: `Not undone: ${r.reason ?? "unknown"}` } : null);
								})
							}
							size="sm"
							type="button"
							variant="outline"
						>
							Undo
						</Button>
					) : null}
				</p>
			) : null}

			{view ? (
				<>
					{book("About you", view.about, { scope: "global" })}
					{view.projects.map((p) =>
						book(p.label, { items: p.items, corrupt: p.corrupt === true, message: p.message }, { scope: "project", workspace: p.label }),
					)}
				</>
			) : (
				<p className="text-xs text-muted-foreground">Checking…</p>
			)}

			<div className="flex items-center gap-2">
				<Button className="min-h-8" onClick={() => void onExport()} size="sm" type="button" variant="outline">
					Export as text
				</Button>
				{confirmClear ? (
					<>
						<Button
							className="min-h-8"
							onClick={() =>
								void act(async () => {
									const r = await desktopClient.invoke<{ ok?: boolean; reason?: string }>("memory_clear", {});
									setConfirmClear(false);
									setNote({
										text: r?.ok === false ? `Not forgotten: ${r.reason ?? "unknown"}` : "Everything was forgotten.",
									});
								})
							}
							size="sm"
							type="button"
							variant="destructive"
						>
							Yes, forget everything
						</Button>
						<Button className="min-h-8" onClick={() => setConfirmClear(false)} size="sm" type="button" variant="ghost">
							Cancel
						</Button>
					</>
				) : (
					<Button className="min-h-8" onClick={() => setConfirmClear(true)} size="sm" type="button" variant="outline">
						Forget everything
					</Button>
				)}
			</div>
		</div>
		</PageFrame>
	);
}
