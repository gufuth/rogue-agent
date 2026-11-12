import { describe, expect, it } from "vitest";
import { createSpendLedger } from "./spend-ledger";

const now = () => new Date(2026, 10, 11, 12);

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
	};
}

describe("wave 10, item 4: the spend ledger tells the truth", () => {
	it("a session total that arrives with no live run behind it is not spent today", () => {
		const ledger = createSpendLedger({ storage: null, now });
		ledger.observe("old-chat", 0, undefined, { live: false });
		// The chat is reopened and its history shows $8 from an earlier day.
		ledger.observe("old-chat", 8, undefined, { live: false });
		expect(ledger.snapshot().todayUsd).toBe(0);
		// A live run on the same chat afterwards counts only what it adds.
		ledger.observe("old-chat", 8.25, undefined, { live: true });
		expect(ledger.snapshot().todayUsd).toBeCloseTo(0.25, 10);
	});

	it("a call that observe already counted is not counted again when it is booked", () => {
		const ledger = createSpendLedger({ storage: null, now });
		ledger.observe("s", 0.5);
		ledger.book("s", "call-1", 0.5);
		expect(ledger.snapshot().todayUsd).toBeCloseTo(0.5, 10);
		expect(ledger.snapshot().lifetimeUsd).toBeCloseTo(0.5, 10);
		// Booking a second, different call still adds it.
		ledger.book("s", "call-2", 0.25);
		expect(ledger.snapshot().todayUsd).toBeCloseTo(0.75, 10);
	});

	it("keeps counting in memory when the store refuses writes, and says so", () => {
		const storage = {
			getItem: () => null,
			setItem: () => {
				throw new Error("QuotaExceededError");
			},
		};
		const ledger = createSpendLedger({ storage, now });
		expect(ledger.isSaving()).toBe(true);
		ledger.book("s", "k1", 0.3);
		ledger.book("s", "k2", 0.2);
		expect(ledger.snapshot().todayUsd).toBeCloseTo(0.5, 10);
		expect(ledger.isSaving()).toBe(false);
	});

	it("keeps counting in memory when the store cannot be read, and says so", () => {
		const real = memoryStorage();
		let broken = false;
		const storage = {
			getItem: (key: string) => {
				if (broken) throw new Error("SecurityError");
				return real.getItem(key);
			},
			setItem: real.setItem,
		};
		const ledger = createSpendLedger({ storage, now });
		ledger.book("s", "k1", 0.3);
		broken = true;
		ledger.book("s", "k2", 0.2);
		expect(ledger.snapshot().todayUsd).toBeCloseTo(0.5, 10);
		expect(ledger.isSaving()).toBe(false);
	});
});
