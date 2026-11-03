import { describe, expect, it } from "vitest";
import { formatUsageChip } from "./token-usage-ring";

describe("formatUsageChip", () => {
	it("shows context left and spend", () => {
		expect(
			formatUsageChip({
				tokensIn: 30000,
				tokensOut: 6000,
				contextWindow: 200000,
				totalCost: 0.0432,
			}),
		).toBe("82% left · $0.043");
	});
	it("leaves out what is not known yet", () => {
		expect(formatUsageChip({ tokensIn: 0, tokensOut: 0, contextWindow: 1000 })).toBeNull();
		expect(
			formatUsageChip({ tokensIn: 10, tokensOut: 0, totalCost: 0.5 }),
		).toBe("$0.500");
	});
	it("never goes below zero", () => {
		expect(
			formatUsageChip({ tokensIn: 5000, tokensOut: 0, contextWindow: 1000 }),
		).toBe("0% left");
	});
});
