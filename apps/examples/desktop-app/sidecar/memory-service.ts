import { resolveClineDataDir } from "@cline/core";
import {
	buildMemoryBlock,
	createMemoryStore,
	type MemoryItem,
	type MemoryScope,
	type MemoryStore,
	type MemoryUndo,
} from "./memory-store";
import { createRememberTool, getMemoryHost } from "./memory-tools";

let shared: MemoryStore | null = null;
/** The one store the app uses; made on first use so imports stay cheap. */
export function getMemoryStore(): MemoryStore {
	shared ??= createMemoryStore({ dir: resolveClineDataDir() });
	return shared;
}

export interface UndoRegistry {
	remember(opId: string, scope: MemoryScope, undo: MemoryUndo): void;
	get(opId: string): { scope: MemoryScope; undo: MemoryUndo } | undefined;
	delete(opId: string): void;
	clear(): void;
	size(): number;
}

/**
 * Undo entries by operation id (one per change, never per note), so an old
 * chat row can only ever undo its own change. Bounded: the oldest are dropped.
 */
export function createUndoRegistry(max = 200): UndoRegistry {
	const map = new Map<string, { scope: MemoryScope; undo: MemoryUndo }>();
	return {
		remember(opId, scope, undo) {
			map.set(opId, { scope, undo });
			while (map.size > max) {
				const oldest = map.keys().next().value;
				if (oldest === undefined) break;
				map.delete(oldest);
			}
		},
		get: (opId) => map.get(opId),
		delete: (opId) => void map.delete(opId),
		clear: () => map.clear(),
		size: () => map.size,
	};
}

const defaultUndos = createUndoRegistry();

/** The `remember` tool, ready to hand to the session builder. */
export const REMEMBER_TOOLS = [
	createRememberTool({
		store: getMemoryStore,
		host: getMemoryHost,
		onSaved: (opId, _itemId, scope, undo) => {
			defaultUndos.remember(opId, scope, undo);
		},
	}),
];

/** Adds the "Things to remember" block to the agent's rules, unless it must not. */
export function withMemoryBlock(
	rules: string | undefined,
	input: { workspace: string; temporary?: boolean },
	store: () => MemoryStore = getMemoryStore,
): string {
	const base = rules ?? "";
	let block: ReturnType<typeof buildMemoryBlock> = null;
	try {
		block = buildMemoryBlock(store(), input);
	} catch {
		return base;
	}
	if (!block) return base;
	const parts = [block.text, block.warning].filter((s): s is string => Boolean(s));
	if (parts.length === 0) return base;
	return base ? `${base}\n\n${parts.join("\n")}` : parts.join("\n");
}

function scopeOf(args: Record<string, unknown>): MemoryScope {
	return args.scope === "project" && typeof args.workspace === "string"
		? { kind: "project", workspace: args.workspace }
		: { kind: "global" };
}

function bookView(result: ReturnType<MemoryStore["list"]>) {
	return result.ok
		? { items: result.items as MemoryItem[], corrupt: false as const }
		: { items: [] as MemoryItem[], corrupt: true as const, message: result.reason };
}

function exportText(store: MemoryStore): string {
	const fmt = (i: MemoryItem) =>
		`- ${i.text} (${i.source}, ${i.kind}, saved ${new Date(i.saved_at).toISOString().slice(0, 10)}${i.pinned ? ", pinned" : ""})`;
	const g = store.list({ kind: "global" });
	const lines = ["About you", ...(g.ok ? g.items.map(fmt) : [g.reason]), ""];
	for (const p of store.listAllProjects()) {
		lines.push(
			p.label,
			...(p.corrupt ? [`(damaged: ${p.message ?? "this memory file could not be read"} It was left as it is.)`] : p.items.map(fmt)),
			"",
		);
	}
	return lines.join("\n");
}

export function createMemoryCommands(
	getStore: () => MemoryStore = getMemoryStore,
	undos: UndoRegistry = defaultUndos,
) {
	return {
		/** Returns undefined when `command` is not a memory command. */
		run(command: string, args: Record<string, unknown> = {}): unknown {
			if (!command.startsWith("memory_")) return undefined;
			const store = getStore();
			switch (command) {
				case "memory_get": {
					const about = bookView(store.list({ kind: "global" }));
					const projects = store.listAllProjects();
					const current =
						typeof args.workspace === "string" && args.workspace
							? bookView(store.list({ kind: "project", workspace: args.workspace }))
							: undefined;
					// "In use" is for the notes a chat would see: the About-you book, plus
					// the open project's book when one is named. With no project named it
					// counts only the About-you book, never every project's notes.
					const workspace = typeof args.workspace === "string" ? args.workspace : "";
					const block = buildMemoryBlock(store, { workspace });
					const total = about.items.length + (current ? current.items.length : 0);
					return {
						enabled: store.isEnabled(),
						about,
						projects,
						current,
						inUse: { used: block?.used ?? 0, total: block?.total ?? total },
					};
				}
				case "memory_set_enabled":
					store.setEnabled(args.enabled !== false);
					return { ok: true, enabled: store.isEnabled() };
				case "memory_update": {
					const r = store.replace(scopeOf(args), String(args.id ?? ""), String(args.text ?? ""));
					return r.ok ? { ok: true, item: r.item, undo: r.undo } : r;
				}
				case "memory_delete": {
					const r = store.remove(scopeOf(args), String(args.id ?? ""));
					return r.ok ? { ok: true, note: r.note, undo: r.undo } : r;
				}
				case "memory_undo_item": {
					const entry = undos.get(String(args.id ?? ""));
					if (!entry) return { ok: false, reason: "That change can no longer be undone here. Use the Memory screen." };
					const r = store.undo(entry.scope, entry.undo);
					if (r.ok) undos.delete(String(args.id));
					return r;
				}
				case "memory_undo":
					return store.undo(scopeOf(args), args.undo as MemoryUndo);
				case "memory_pin":
					return store.setPinned(scopeOf(args), String(args.id ?? ""), args.pinned === true);
				case "memory_clear": {
					const r = store.clear("everything");
					// Nothing left to undo back into: drop every outstanding Undo.
					if (r.ok) undos.clear();
					return r;
				}
				case "memory_export":
					return { text: exportText(store) };
				default:
					return undefined;
			}
		},
	};
}

export const memoryCommands = createMemoryCommands();
