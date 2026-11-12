// @vitest-environment node
//
// Wave 13, item 22 (ledger part): with no storage the ledger must not claim to
// be saved, and the app's consumers share one in-memory record.
import { beforeEach, describe, expect, it } from "vitest";
import { createSpendLedger, resetSharedSpendMemoryForTests } from "./spend-ledger";

const now = () => new Date(2026, 10, 11, 12, 0, 0);

beforeEach(() => resetSharedSpendMemoryForTests());

describe("wave 13, item 22: spend ledger with no storage", () => {
	it("does not say it is saving when there is no storage", () => {
		const ledger = createSpendLedger({ storage: null, now });
		expect(ledger.isSaving()).toBe(false);
		ledger.book("s", "k1", 0.4);
		expect(ledger.isSaving()).toBe(false);
		expect(ledger.snapshot().todayUsd).toBeCloseTo(0.4, 10);
	});

	it("shared consumers see the same in-memory spend", () => {
		const a = createSpendLedger({ storage: null, now, shared: true });
		const b = createSpendLedger({ storage: null, now, shared: true });
		a.book("s", "k1", 0.4);
		expect(b.snapshot().todayUsd).toBeCloseTo(0.4, 10);
		b.book("s", "k2", 0.1);
		expect(a.snapshot().todayUsd).toBeCloseTo(0.5, 10);
	});

	it("unshared ledgers stay separate, as before", () => {
		const a = createSpendLedger({ storage: null, now });
		const b = createSpendLedger({ storage: null, now });
		a.book("s", "k1", 0.4);
		expect(b.snapshot().todayUsd).toBe(0);
	});
});
