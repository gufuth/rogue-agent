// A tiny limit must not be rounded away in "Spent today" ("$0.015", not "$0.01").
import { describe, expect, it } from "vitest";
import { formatSpendToday } from "./spend-today";

describe("formatSpendToday with a small limit", () => {
	it("keeps three decimals under a dollar", () => {
		expect(formatSpendToday({ todayUsd: 0.034 }, 0.015)).toBe(
			"Spent today: $0.034 of $0.015",
		);
	});
	it("still shows whole and cent limits plainly", () => {
		expect(formatSpendToday({ todayUsd: 0.5 }, 20)).toBe(
			"Spent today: $0.500 of $20",
		);
		expect(formatSpendToday({ todayUsd: 1.5 }, 7.5)).toBe(
			"Spent today: $1.50 of $7.50",
		);
	});
});
