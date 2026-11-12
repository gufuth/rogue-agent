/**
 * Books every model call into the spend ledger when its usage event arrives,
 * for every session (LIVE_APP_TESTS_7 new bug 1: the ledger used to book a
 * call only once its session was opened, so today's and the lifetime totals
 * lagged behind work running in other sessions).
 *
 * Each sidecar `chat_event` carries the boot id and a per-session index, so
 * `${boot}:${sessionId}:${index}` identifies one usage event. The ledger
 * de-duplicates on that key, so a second window listening to the same events
 * books nothing extra.
 */
import { mirrorSpendGuard } from "./spend-guard-mirror";
import { desktopClient, isTauriAvailable } from "@/lib/desktop-client";
import { resendEngineRetryOnReconnect, routingSettingsStore } from "./settings-store";
import { createSpendLedger, type SpendLedger } from "./spend-ledger";

type Subscribe = (
	eventName: string,
	handler: (payload: unknown) => void,
) => () => void;

const finiteCost = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: undefined;

/** The ledger key and cost of a `chat_usage` event, or null when it carries none. */
export function usageBookingFromChatEvent(payload: unknown): {
	sessionId: string;
	callKey: string;
	costUsd: number;
	estimatedUsd?: number;
} | null {
	if (!payload || typeof payload !== "object") return null;
	const event = payload as {
		sessionId?: unknown;
		stream?: unknown;
		chunk?: unknown;
		index?: unknown;
		boot?: unknown;
		ts?: unknown;
	};
	if (event.stream !== "chat_usage") return null;
	if (typeof event.sessionId !== "string" || !event.sessionId) return null;
	if (typeof event.chunk !== "string") return null;
	let usage: { cost?: unknown; estimatedCost?: unknown };
	try {
		usage = JSON.parse(event.chunk) as typeof usage;
	} catch {
		return null;
	}
	const costUsd = finiteCost(usage?.cost);
	if (costUsd === undefined) return null;
	// Without an index the event cannot be told apart from a repeat; fall back
	// to the timestamp, which the sidecar sets once per emitted chunk.
	const position =
		typeof event.index === "number"
			? `i${event.index}`
			: typeof event.ts === "number"
				? `t${event.ts}`
				: null;
	if (position === null) return null;
	const boot = typeof event.boot === "string" ? event.boot : "";
	const estimatedUsd = finiteCost(usage.estimatedCost);
	return {
		sessionId: event.sessionId,
		callKey: `${boot}:${event.sessionId}:${position}`,
		costUsd,
		...(estimatedUsd !== undefined ? { estimatedUsd } : {}),
	};
}

/**
 * The session on screen. Its own hook (use-routing-engine.ts) enforces the
 * daily cap for it and shows the banner, so the background cap skips it.
 */
let foregroundSessionId: string | null = null;
export function setForegroundSpendSession(sessionId: string | null): void {
	foregroundSessionId = sessionId;
}

export type BackgroundCapStop = {
	sessionId: string;
	todayUsd: number;
	limitUsd: number;
};
type CapStopListener = (stop: BackgroundCapStop) => void;
const capStopListeners = new Set<CapStopListener>();
/** Told whenever a background run is stopped by the daily cap. */
export function onBackgroundCapStop(listener: CapStopListener): () => void {
	capStopListeners.add(listener);
	return () => capStopListeners.delete(listener);
}

export type BackgroundCap = {
	/** Daily limit in USD, or null for no limit. */
	limitUsd: () => number | null;
	/** Session the user is looking at; skipped (its own hook handles it). */
	foregroundSessionId: () => string | null;
	/** Stop a session's run. */
	abort: (sessionId: string) => void;
	onStop?: (stop: BackgroundCapStop) => void;
};

/**
 * Listen to every session's usage events and book them. With `cap`, a
 * session other than the one on screen whose call takes today's total to the
 * limit or past it is stopped (finding f18: the cap used to stop only the
 * session on screen). A call already running finishes and is booked, so a
 * run can overshoot the limit by at most the one call in flight.
 * Returns unsubscribe.
 */
export function watchSpendBooking(options: {
	subscribe: Subscribe;
	ledger: Pick<SpendLedger, "book">;
	cap?: BackgroundCap;
}): () => void {
	// Sessions stopped at a given total; a session is stopped once per breach,
	// and again only if it keeps spending after the stop.
	const stoppedAt = new Map<string, number>();
	return options.subscribe("chat_event", (payload) => {
		const booking = usageBookingFromChatEvent(payload);
		if (!booking) return;
		const snap = options.ledger.book(
			booking.sessionId,
			booking.callKey,
			booking.costUsd,
			booking.estimatedUsd,
		);
		const cap = options.cap;
		if (!cap) return;
		const limit = cap.limitUsd();
		if (limit === null || !(snap.todayUsd >= limit)) {
			stoppedAt.clear();
			return;
		}
		if (booking.sessionId === cap.foregroundSessionId()) return;
		const previous = stoppedAt.get(booking.sessionId);
		if (previous !== undefined && snap.todayUsd <= previous) return;
		stoppedAt.set(booking.sessionId, snap.todayUsd);
		cap.abort(booking.sessionId);
		const stop = {
			sessionId: booking.sessionId,
			todayUsd: snap.todayUsd,
			limitUsd: limit,
		};
		cap.onStop?.(stop);
	});
}

/** App-level watcher (page.tsx): books every session's calls into the stored ledger. */
export function watchDesktopSpendBooking(): () => void {
	if (!isTauriAvailable()) return () => {};
	let storage: Storage | null = null;
	try {
		storage = typeof window === "undefined" ? null : window.localStorage;
	} catch {
		storage = null;
	}
	const ledger = createSpendLedger({ storage, shared: true });
	// Wave 11: the helper checks the daily limit itself before compaction and
	// team starts, so it is told the limit and today's spend.
	const stopMirror = mirrorSpendGuard({
		ledger,
		settings: routingSettingsStore,
		invoke: (command, args) => desktopClient.invoke(command, args),
		// A restarted helper has no figure: send it again on every reconnect.
		subscribeConnection: (handler) =>
			desktopClient.subscribeTransportState((state) => handler(state === "connected")),
	});
	// Wave 17: the same for the "Automatic retry" switch.
	const stopRetryResend = resendEngineRetryOnReconnect(
		routingSettingsStore,
		(handler) =>
			desktopClient.subscribeTransportState((state) => handler(state === "connected")),
	);
	const stopBooking = watchSpendBooking({
		subscribe: (eventName, handler) =>
			desktopClient.subscribe(eventName, handler),
		ledger,
		cap: {
			limitUsd: () => routingSettingsStore.get().dailySpendLimitUsd,
			foregroundSessionId: () => foregroundSessionId,
			abort: (sessionId) => {
				void desktopClient
					.invoke("chat_session_command", {
						request: { action: "abort", sessionId, config: {} },
					})
					.catch(() => {});
			},
			onStop: (stop) => {
				for (const listener of capStopListeners) listener(stop);
			},
		},
	});
	return () => {
		stopMirror();
		stopRetryResend();
		stopBooking();
	};
}
