import { describe, expect, it } from "vitest";
import {
	settingsForTrustStep,
	TRUST_STEPS,
	trustStepFor,
} from "@/lib/trust-dial";

describe("trust dial", () => {
	it("maps every step to settings and back", () => {
		for (const step of TRUST_STEPS) {
			expect(trustStepFor(settingsForTrustStep(step.id))).toBe(step.id);
		}
	});
	it("treats asking as the safest step whatever the access mode", () => {
		expect(trustStepFor({ ask: true, mode: "full" })).toBe("ask");
	});
	it("only Go turns on full access", () => {
		expect(settingsForTrustStep("go").mode).toBe("full");
		expect(settingsForTrustStep("guarded").mode).toBe("guarded");
		expect(settingsForTrustStep("ask")).toEqual({
			ask: true,
			mode: "guarded",
		});
	});
	it("says something plain at each step", () => {
		for (const step of TRUST_STEPS)
			expect(step.says.length).toBeGreaterThan(20);
	});
});
