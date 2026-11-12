import { describe, expect, it } from "vitest";
import { NO_REFUSALS, stepRefusals } from "./refusal-streak";

const no = { kind: "reject" as const, toolName: "run_commands", input: { commands: ["npm test"] } };

describe("stepRefusals", () => {
	it("stops on the third no in a row and lists what was refused", () => {
		const a = stepRefusals(NO_REFUSALS, no);
		const b = stepRefusals(a.streak, no);
		expect(a.stop || b.stop).toBe(false);
		const c = stepRefusals(b.streak, no);
		expect(c.stop).toBe(true);
		expect(c.message).toContain("You said no 3 times. Tell it what you want instead.");
		expect(c.message).toContain("Refused:");
	});
	it("a yes in between starts the count again", () => {
		const a = stepRefusals(NO_REFUSALS, no);
		const b = stepRefusals(a.streak, no);
		const y = stepRefusals(b.streak, { kind: "approve" });
		expect(stepRefusals(stepRefusals(y.streak, no).streak, no).stop).toBe(false);
	});
});
