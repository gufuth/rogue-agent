/**
 * Shared, observable routing settings. The chat pane (routing engine) and the
 * Settings screen both read and write through here, so a change made in
 * Settings applies to the running chat immediately. Persistence is the
 * webview's localStorage (documented limitation: not synced across machines).
 */
import { desktopClient } from "@/lib/desktop-client";
import { readRoutingSettings, writeRoutingSettings } from "./routing-settings";
import { DEFAULT_ROUTING_SETTINGS, type RoutingSettings } from "./types";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function createRoutingSettingsStore(
	storage: StorageLike | null,
	/** Wave 14: told the "Automatic retry" value when first read and when it changes. */
	onEngineRetryChange?: (enabled: boolean) => void,
) {
	let current: RoutingSettings | null = null;
	const listeners = new Set<() => void>();
	const tell = (enabled: boolean) => {
		try {
			onEngineRetryChange?.(enabled);
		} catch {
			// the engine copy is best effort; the saved setting still stands
		}
	};
	return {
		get(): RoutingSettings {
			if (!current) {
				current = readRoutingSettings(storage);
				tell(current.autoRetryTransient);
			}
			return current;
		},
		set(next: RoutingSettings): void {
			const before = current ?? readRoutingSettings(storage);
			current = next;
			if (before.autoRetryTransient !== next.autoRetryTransient) {
				tell(next.autoRetryTransient);
			}
			writeRoutingSettings(storage, next);
			for (const listener of listeners) listener();
		},
		/** Wave 17: send the saved value again (a restarted helper forgot it). */
		resendEngineRetry(): void {
			tell((current ?? readRoutingSettings(storage)).autoRetryTransient);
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

/**
 * Wave 17: a helper that restarts has forgotten the "Automatic retry" value,
 * so it is sent again whenever the connection comes back (same pattern as the
 * spend limit mirror). The first report only says where we are.
 */
export function resendEngineRetryOnReconnect(
	store: { resendEngineRetry(): void },
	subscribeConnection: (handler: (connected: boolean) => void) => () => void,
): () => void {
	let last: boolean | null = null;
	return subscribeConnection((connected) => {
		const wasUp = last;
		last = connected;
		if (connected && wasUp !== null && wasUp !== true) store.resendEngineRetry();
	});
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
	(enabled) => {
		void desktopClient
			.invoke("set_engine_retry", { enabled })
			.catch(() => undefined);
	},
);
