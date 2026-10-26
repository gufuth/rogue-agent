import { describe, expect, it } from "vitest";
import { formatRoutingEventCost, formatUsdPrecise } from "./format-cost";

describe("routing log cost text (LIVE_APP_TESTS_7 new bug 8)", () => {
	it("keeps sub-cent amounts instead of rounding them to $0.00", () => {
		// The value seen in a real session routing log.
		expect(formatUsdPrecise(0.0022442)).toBe("$0.0022");
		expect(formatUsdPrecise(0)).toBe("$0.00");
		expect(formatUsdPrecise(1.234)).toBe("$1.23");
	});

	it("says the amount is the session total so far", () => {
		expect(
			formatRoutingEventCost({ costUsd: 0.0022442, costKind: "confirmed" }),
		).toBe("session total so far $0.0022 (from OpenRouter)");
		expect(formatRoutingEventCost({ costUsd: 0.5, costKind: "estimated" })).toBe(
			"session total so far $0.50 (includes estimates)",
		);
	});

	it("the spend-limit line says today's spend, not a session total", () => {
		expect(
			formatRoutingEventCost({ costUsd: 3, costKind: "estimated" }, "today"),
		).toBe("spent today $3.00 (includes estimates)");
	});
});
