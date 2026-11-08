import { describe, expect, it } from "vitest";
import { findUnbackedActionClaim } from "./unbacked-action-claim";

describe("unbacked action claim", () => {
	it("flags first-person past-tense action claims", () => {
		expect(findUnbackedActionClaim("Done. I've created the file for you.")).toBeTruthy();
		expect(findUnbackedActionClaim("I have deleted the old folder.")).toBeTruthy();
		expect(findUnbackedActionClaim("I just ran the tests.")).toBeTruthy();
	});

	it("ignores plans, questions and code", () => {
		expect(findUnbackedActionClaim("I will create the file next.")).toBeUndefined();
		expect(findUnbackedActionClaim("Should I delete it?")).toBeUndefined();
		expect(findUnbackedActionClaim("```\nI created x\n```")).toBeUndefined();
		expect(findUnbackedActionClaim("The file was created earlier by git.")).toBeUndefined();
	});
});
