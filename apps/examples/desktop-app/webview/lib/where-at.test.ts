import { describe, expect, it } from "vitest";
import { whereAreYouAt } from "./where-at";

const base = {
	busy: true,
	stageLabel: "Make the page",
	stageIndex: 2,
	stageTotal: 4,
	activity: "Writing a file",
	worked: "1:20",
	steps: 6,
	costText: "$0.04",
	waitingOnYou: false,
	waitedFor: null,
};

describe("whereAreYouAt", () => {
	it("says the stage, the step and the totals", () => {
		expect(whereAreYouAt(base)).toEqual([
			"Stage 2 of 4: Make the page.",
			"Right now: Writing a file.",
			"So far: worked 1:20, 6 steps done, $0.04 spent.",
		]);
	});
	it("says plainly when it is waiting on you", () => {
		const lines = whereAreYouAt({ ...base, waitingOnYou: true, waitedFor: "2:10" });
		expect(lines[0]).toBe("It is waiting for your answer (2:10 so far). It will not carry on until you reply.");
		expect(lines.join(" ")).not.toContain("Right now");
	});
	it("handles no plan and a finished run", () => {
		expect(whereAreYouAt({ ...base, stageLabel: null })[0]).toBe("It is working.");
		expect(whereAreYouAt({ ...base, busy: false })[0]).toBe("The agent is not working right now.");
	});
});
