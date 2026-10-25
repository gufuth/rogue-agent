/**
 * RoutingStore backed by the desktop sidecar (durable, per session, survives a
 * restart), with the webview's localStorage as a labelled fallback for when
 * the sidecar is unreachable. Both are written so a later hydrate can merge.
 */
import { desktopClient } from "@/lib/desktop-client";
import { createLocalStorageRoutingStore } from "./routing-log";
import type { RoutingEvent, RoutingStore } from "./types";

type Invoke = <T>(
	command: string,
	args?: Record<string, unknown>,
) => Promise<T>;

export function createSidecarRoutingStore(options: {
	storage: Pick<Storage, "getItem" | "setItem"> | null;
	invoke?: Invoke;
}): RoutingStore {
	const invoke: Invoke =
		options.invoke ?? ((command, args) => desktopClient.invoke(command, args));
	const local = options.storage
		? createLocalStorageRoutingStore(options.storage)
		: null;
	return {
		async append(sessionId, event) {
			await local?.append(sessionId, event);
			try {
				await invoke("routing_event_append", { sessionId, event });
			} catch {
				// localStorage copy above keeps the event; nothing else to do.
			}
		},
		async read(sessionId) {
			let remote: RoutingEvent[] = [];
			try {
				const res = await invoke<{ events?: RoutingEvent[] }>(
					"routing_events_read",
					{ sessionId },
				);
				remote = Array.isArray(res?.events) ? res.events : [];
			} catch {
				remote = [];
			}
			const stored = local ? await local.read(sessionId) : [];
			const seen = new Set(remote.map((e) => e.id));
			return [...remote, ...stored.filter((e) => !seen.has(e.id))].sort(
				(a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0),
			);
		},
	};
}
