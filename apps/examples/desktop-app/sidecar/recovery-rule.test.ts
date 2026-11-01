import { describe, expect, it } from "vitest";
import { ROGUE_RECOVERY_RULE, withRecoveryRule } from "./recovery-rule";

describe("withRecoveryRule", () => {
	it("returns the default rule alone when no rules were supplied", () => {
		expect(withRecoveryRule(undefined)).toBe(ROGUE_RECOVERY_RULE);
	});

	it("puts the default rule before session rules", () => {
		const out = withRecoveryRule("Use tabs.");
		expect(out.startsWith(ROGUE_RECOVERY_RULE)).toBe(true);
		expect(out.endsWith("Use tabs.")).toBe(true);
	});

	it("keeps the exempt list so the agent still stops for credentials", () => {
		expect(ROGUE_RECOVERY_RULE).toMatch(/passwords or credentials/);
		expect(ROGUE_RECOVERY_RULE).toMatch(/Routes tried/);
	});
});
