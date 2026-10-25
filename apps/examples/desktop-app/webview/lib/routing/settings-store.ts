/**
 * Shared, observable routing settings. The chat pane (routing engine) and the
 * Settings screen both read and write through here, so a change made in
 * Settings applies to the running chat immediately. Persistence is the
 * webview's localStorage (documented limitation: not synced across machines).
 */
import { readRoutingSettings, writeRoutingSettings } from "./routing-settings";
import { DEFAULT_ROUTING_SETTINGS, type RoutingSettings } from "./types";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function createRoutingSettingsStore(storage: StorageLike | null) {
	let current: RoutingSettings | null = null;
	const listeners = new Set<() => void>();
	return {
		get(): RoutingSettings {
			if (!current) current = readRoutingSettings(storage);
			return current;
		},
		set(next: RoutingSettings): void {
			current = next;
			writeRoutingSettings(storage, next);
			for (const listener of listeners) listener();
		},
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		serverSnapshot(): RoutingSettings {
			return DEFAULT_ROUTING_SETTINGS;
		},
	};
}

function browserStorage(): StorageLike | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

export const routingSettingsStore = createRoutingSettingsStore(
	browserStorage(),
);
