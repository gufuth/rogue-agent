import { describe, expect, it } from "vitest";
import { usageBookingFromChatEvent, watchSpendBooking } from "./spend-booking";
import { createSpendLedger, onSpendLedgerChange } from "./spend-ledger";

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
	};
}

const now = () => new Date(2026, 9, 26, 12);

function usageEvent(
	sessionId: string,
	index: number,
	cost: number,
	estimatedCost?: number,
) {
	return {
		sessionId,
		stream: "chat_usage",
		chunk: JSON.stringify({
			inputTokens: 100,
			outputTokens: 10,
			cost,
			...(estimatedCost !== undefined ? { estimatedCost } : {}),
		}),
		ts: 1_000 + index,
		index,
		boot: "boot-1",
	};
}

/** A minimal event bus standing in for desktopClient.subscribe. */
function bus() {
	const handlers = new Set<(payload: unknown) => void>();
	return {
		subscribe: (_name: string, handler: (payload: unknown) => void) => {
			handlers.add(handler);
			return () => void handlers.delete(handler);
		},
		emit: (payload: unknown) => {
			for (const h of handlers) h(payload);
		},
	};
}

describe("spend booked at call completion (LIVE_APP_TESTS_7 new bug 1)", () => {
	it("books a call in a session that is not on screen as soon as it finishes", () => {
		const storage = memoryStorage();
		const events = bus();
		watchSpendBooking({
			subscribe: events.subscribe,
			ledger: createSpendLedger({ storage, now }),
		});
		events.emit(usageEvent("background", 1, 0.0123));
		expect(createSpendLedger({ storage, now }).snapshot()).toMatchObject({
			todayUsd: 0.0123,
			lifetimeUsd: 0.0123,
		});
	});

	it("opening that session later adds nothing more", () => {
		const storage = memoryStorage();
		const events = bus();
		watchSpendBooking({
			subscribe: events.subscribe,
			ledger: createSpendLedger({ storage, now }),
		});
		events.emit(usageEvent("s1", 1, 0.01));
		events.emit(usageEvent("s1", 2, 0.02));
		// The chat view hydrates the session and reports its running total.
		const viewer = createSpendLedger({ storage, now });
		viewer.observe("s1", 0);
		viewer.observe("s1", 0.03);
		expect(viewer.snapshot().todayUsd).toBeCloseTo(0.03, 12);
		expect(viewer.snapshot().lifetimeUsd).toBeCloseTo(0.03, 12);
	});

	it("a viewed session fed both ways (event, then running total) counts once", () => {
		const storage = memoryStorage();
		const events = bus();
		watchSpendBooking({
			subscribe: events.subscribe,
			ledger: createSpendLedger({ storage, now }),
		});
		const viewer = createSpendLedger({ storage, now });
		viewer.observe("s1", 0.5); // history before this run
		events.emit(usageEvent("s1", 7, 0.25));
		viewer.observe("s1", 0.75);
		expect(viewer.snapshot().todayUsd).toBeCloseTo(0.75, 12);
	});

	it("two windows listening to the same events add nothing extra", () => {
		const storage = memoryStorage();
		const events = bus();
		watchSpendBooking({
			subscribe: events.subscribe,
			ledger: createSpendLedger({ storage, now }),
		});
		watchSpendBooking({
			subscribe: events.subscribe,
			ledger: createSpendLedger({ storage, now }),
		});
		events.emit(usageEvent("s1", 1, 0.4));
		expect(createSpendLedger({ storage, now }).snapshot().todayUsd).toBeCloseTo(
			0.4,
			12,
		);
	});

	it("a replayed event (same boot and index) adds nothing, a new one does", () => {
		const storage = memoryStorage();
		const events = bus();
		watchSpendBooking({
			subscribe: events.subscribe,
			ledger: createSpendLedger({ storage, now }),
		});
		events.emit(usageEvent("s1", 3, 0.1));
		events.emit(usageEvent("s1", 3, 0.1));
		events.emit(usageEvent("s1", 4, 0.1));
		expect(createSpendLedger({ storage, now }).snapshot().todayUsd).toBeCloseTo(
			0.2,
			12,
		);
	});

	it("keeps the catalog-priced part apart", () => {
		const storage = memoryStorage();
		const ledger = createSpendLedger({ storage, now });
		ledger.book("s1", "k1", 0.3, 0.3);
		ledger.book("s1", "k2", 0.2);
		expect(ledger.snapshot()).toMatchObject({
			todayUsd: 0.5,
			todayEstimatedUsd: 0.3,
		});
		// The view later reports the same estimated total: no re-count.
		ledger.observe("s1", 0.5, 0.3);
		expect(ledger.snapshot()).toMatchObject({
			todayUsd: 0.5,
			todayEstimatedUsd: 0.3,
		});
	});

	it("tells the meter when a booking lands", () => {
		const ledger = createSpendLedger({ storage: memoryStorage(), now });
		let calls = 0;
		const off = onSpendLedgerChange(() => {
			calls += 1;
		});
		ledger.book("s1", "k1", 0.01);
		off();
		ledger.book("s1", "k2", 0.01);
		expect(calls).toBe(1);
	});

	it("ignores events without a cost or a key", () => {
		expect(usageBookingFromChatEvent(usageEvent("s1", 1, 0))).toBeNull();
		expect(
			usageBookingFromChatEvent({ ...usageEvent("s1", 1, 0.1), stream: "chat_text" }),
		).toBeNull();
		expect(
			usageBookingFromChatEvent({
				sessionId: "s1",
				stream: "chat_usage",
				chunk: JSON.stringify({ cost: 0.1 }),
			}),
		).toBeNull();
		expect(usageBookingFromChatEvent(usageEvent("s1", 9, 0.1, 0.05))).toEqual({
			sessionId: "s1",
			callKey: "boot-1:s1:i9",
			costUsd: 0.1,
			estimatedUsd: 0.05,
		});
	});
});

describe("daily cap stops runs in background sessions (finding f18)", () => {
	function capped(limit: number | null, foreground: string | null = null) {
		const storage = memoryStorage();
		const events = bus();
		const aborted: string[] = [];
		const stops: unknown[] = [];
		watchSpendBooking({
			subscribe: events.subscribe,
			ledger: createSpendLedger({ storage, now }),
			cap: {
				limitUsd: () => limit,
				foregroundSessionId: () => foreground,
				abort: (id) => aborted.push(id),
				onStop: (s) => stops.push(s),
			},
		});
		return { events, aborted, stops };
	}

	it("stops a background session whose call reaches the limit", () => {
		const { events, aborted, stops } = capped(1);
		events.emit(usageEvent("bg", 1, 0.6));
		expect(aborted).toEqual([]);
		events.emit(usageEvent("bg", 2, 0.5));
		expect(aborted).toEqual(["bg"]);
		expect(stops).toEqual([{ sessionId: "bg", todayUsd: 1.1, limitUsd: 1 }]);
	});

	it("stops every background session that spends past the limit", () => {
		const { events, aborted } = capped(1);
		events.emit(usageEvent("a", 1, 1.2));
		events.emit(usageEvent("b", 1, 0.01));
		expect(aborted).toEqual(["a", "b"]);
	});

	it("leaves the session on screen to its own hook", () => {
		const { events, aborted } = capped(1, "fg");
		events.emit(usageEvent("fg", 1, 2));
		expect(aborted).toEqual([]);
	});

	it("does nothing with no limit set", () => {
		const { events, aborted } = capped(null);
		events.emit(usageEvent("bg", 1, 50));
		expect(aborted).toEqual([]);
	});

	it("does not stop the same session twice for a repeated event", () => {
		const { events, aborted } = capped(1);
		events.emit(usageEvent("bg", 1, 1.5));
		events.emit(usageEvent("bg", 1, 1.5));
		expect(aborted).toEqual(["bg"]);
	});
});
