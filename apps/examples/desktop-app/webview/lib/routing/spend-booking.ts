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
import { desktopClient, isTauriAvailable } from "@/lib/desktop-client";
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

/** Listen to every session's usage events and book them. Returns unsubscribe. */
export function watchSpendBooking(options: {
	subscribe: Subscribe;
	ledger: Pick<SpendLedger, "book">;
}): () => void {
	return options.subscribe("chat_event", (payload) => {
		const booking = usageBookingFromChatEvent(payload);
		if (!booking) return;
		options.ledger.book(
			booking.sessionId,
			booking.callKey,
			booking.costUsd,
			booking.estimatedUsd,
		);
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
	return watchSpendBooking({
		subscribe: (eventName, handler) =>
			desktopClient.subscribe(eventName, handler),
		ledger: createSpendLedger({ storage }),
	});
}
