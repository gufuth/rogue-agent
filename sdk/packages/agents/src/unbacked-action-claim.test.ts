import { describe, expect, it } from "vitest";
import { findUnbackedActionClaim } from "./unbacked-action-claim";

describe("unbacked action claim", () => {
	it("flags first-person past-tense action claims", () => {
		expect(findUnbackedActionClaim("Done. I've created the file for you.")).toBeTruthy();
		expect(findUnbackedActionClaim("I have deleted the old folder.")).toBeTruthy();
		expect(findUnbackedActionClaim("I just ran the tests.")).toBeTruthy();
		expect(findUnbackedActionClaim("I fixed the bug in cart.js.")).toBeTruthy();
		expect(findUnbackedActionClaim("I installed the dependency.")).toBeTruthy();
	});

	it("ignores normal-chat wording about the reply itself", () => {
		expect(findUnbackedActionClaim("I created a checklist below.")).toBeUndefined();
		expect(findUnbackedActionClaim("I wrote you a short poem.")).toBeUndefined();
		expect(findUnbackedActionClaim("I ran the numbers and it comes to 42.")).toBeUndefined();
		expect(findUnbackedActionClaim("I've updated the draft. Here's the new version.")).toBeUndefined();
		expect(findUnbackedActionClaim("I added a summary at the top.")).toBeUndefined();
	});

	it("ignores plans, questions and code", () => {
		expect(findUnbackedActionClaim("I will create the file next.")).toBeUndefined();
		expect(findUnbackedActionClaim("Should I delete it?")).toBeUndefined();
		expect(findUnbackedActionClaim("I created the migration and ran the tests earlier.")).toBeUndefined();
		expect(findUnbackedActionClaim("As I said, I already deleted the folder yesterday.")).toBeUndefined();
		expect(findUnbackedActionClaim("```\nI created x\n```")).toBeUndefined();
		expect(findUnbackedActionClaim("The file was created earlier by git.")).toBeUndefined();
	});
});
