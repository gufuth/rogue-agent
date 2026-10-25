/**
 * Append-only routing event log with durable storage behind an interface.
 * In-memory view for the UI, store for restarts. Everything written passes
 * through redaction first.
 */
import { redactDeep, safeText } from "./redact";
import type { RoutingEvent, RoutingStore } from "./types";

export const MAX_EVENTS_PER_SESSION = 500;

export function createMemoryRoutingStore(): RoutingStore & {
	dump(): Record<string, RoutingEvent[]>;
} {
	const data = new Map<string, RoutingEvent[]>();
	return {
		async append(sessionId, event) {
			const list = data.get(sessionId) ?? [];
			list.push(event);
			data.set(sessionId, list);
		},
		async read(sessionId) {
			return [...(data.get(sessionId) ?? [])];
		},
		dump() {
			return Object.fromEntries(data);
		},
	};
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** Fallback store when the sidecar is not reachable: webview localStorage. */
export function createLocalStorageRoutingStore(
	storage: StorageLike,
	prefix = "rogue.routing-events.v1.",
): RoutingStore {
	return {
		async append(sessionId, event) {
			try {
				const raw = storage.getItem(prefix + sessionId);
				const list: RoutingEvent[] = raw ? JSON.parse(raw) : [];
				list.push(event);
				storage.setItem(
					prefix + sessionId,
					JSON.stringify(list.slice(-MAX_EVENTS_PER_SESSION)),
				);
			} catch {
				// Best effort.
			}
		},
		async read(sessionId) {
			try {
				const raw = storage.getItem(prefix + sessionId);
				return raw ? (JSON.parse(raw) as RoutingEvent[]) : [];
			} catch {
				return [];
			}
		},
	};
}

export type NewRoutingEvent = Omit<
	RoutingEvent,
	"schemaVersion" | "id" | "at"
> & { at?: string };

export type RoutingLog = {
	append(event: NewRoutingEvent): RoutingEvent;
	events(sessionId: string): RoutingEvent[];
	hydrate(sessionId: string): Promise<RoutingEvent[]>;
	/** Resolves when every append so far reached the store. */
	flush(): Promise<void>;
};

export function createRoutingLog(options: {
	store: RoutingStore;
	now?: () => Date;
	newId?: () => string;
}): RoutingLog {
	const sessions = new Map<string, RoutingEvent[]>();
	let counter = 0;
	let pending: Promise<void> = Promise.resolve();
	const now = options.now ?? (() => new Date());
	const newId =
		options.newId ?? (() => `re_${Date.now().toString(36)}_${counter++}`);

	return {
		append(input) {
			const event = redactDeep<RoutingEvent>({
				...input,
				schemaVersion: 1,
				id: newId(),
				at: input.at ?? now().toISOString(),
				...(input.error
					? {
							error: { ...input.error, message: safeText(input.error.message) },
						}
					: {}),
				...(input.notice ? { notice: safeText(input.notice, 400) } : {}),
			});
			const list = sessions.get(event.sessionId) ?? [];
			list.push(event);
			if (list.length > MAX_EVENTS_PER_SESSION) list.shift();
			sessions.set(event.sessionId, list);
			pending = pending
				.then(() => options.store.append(event.sessionId, event))
				.catch(() => undefined);
			return event;
		},
		events(sessionId) {
			return [...(sessions.get(sessionId) ?? [])];
		},
		async hydrate(sessionId) {
			const stored = await options.store.read(sessionId);
			const live = sessions.get(sessionId) ?? [];
			const known = new Set(live.map((e) => e.id));
			const merged = [...stored.filter((e) => !known.has(e.id)), ...live].slice(
				-MAX_EVENTS_PER_SESSION,
			);
			sessions.set(sessionId, merged);
			return [...merged];
		},
		flush() {
			return pending;
		},
	};
}
