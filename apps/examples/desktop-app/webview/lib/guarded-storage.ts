/**
 * The one place the app reads and writes browser storage (wave 9).
 *
 * Storage can be blocked or full. When a write is refused, the value is kept
 * in memory for the rest of this run, so a change the person just made still
 * takes effect and a read right afterwards sees it. Nothing here throws.
 */
const memory = new Map<string, string>();
// Keys removed while storage refused to remove them. Reads see them as empty.
const removed = new Set<string>();

function nativeStorage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

export const guardedStorage = {
	getItem(key: string): string | null {
		// A value only sits in memory when storage refused it, so it is newer
		// than anything storage still holds.
		const kept = memory.get(key);
		if (kept !== undefined) return kept;
		if (removed.has(key)) return null;
		try {
			return nativeStorage()?.getItem(key) ?? null;
		} catch {
			return null;
		}
	},
	setItem(key: string, value: string): void {
		try {
			const storage = nativeStorage();
			if (!storage) throw new Error("no storage");
			storage.setItem(key, value);
			memory.delete(key);
			removed.delete(key);
		} catch {
			memory.set(key, value);
			removed.delete(key);
		}
	},
	removeItem(key: string): void {
		memory.delete(key);
		try {
			const storage = nativeStorage();
			if (storage) storage.removeItem(key);
			removed.delete(key);
		} catch {
			// Storage refused: remember the removal so the older value stays gone.
			removed.add(key);
		}
	},
};

/** Test helper: forget everything kept in memory. */
export function resetGuardedStorageMemoryForTests(): void {
	memory.clear();
	removed.clear();
}
