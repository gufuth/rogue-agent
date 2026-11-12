import { describe, expect, it } from "vitest";
import {
	approvalButtonLabels,
	describeApprovalQuestion,
	describeApprovalTouch,
} from "./approval-touch-line";

// Wave 26: the memory tool's approval card says what it is about, in plain
// words, instead of the raw tool name.
describe("remember approval wording (wave 26)", () => {
	const add = { toolName: "remember", input: { action: "add", text: "Prefers short commit messages", noteText: "Prefers short commit messages" } };

	it("asks 'Save this note?' with the note, not the tool name", () => {
		const q = describeApprovalQuestion(add);
		expect(q).toContain("Save this note");
		expect(q).toContain("Prefers short commit messages");
		expect(q).not.toContain("remember");
		expect(describeApprovalTouch(add)).not.toContain('tool "remember"');
	});

	it("says change and forget in plain words", () => {
		expect(
			describeApprovalQuestion({ toolName: "remember", input: { action: "forget", id: "m-1", noteText: "Likes tea" } }),
		).toMatch(/Forget this note.*Likes tea/);
		expect(
			describeApprovalQuestion({ toolName: "remember", input: { action: "change", id: "m-1", text: "Likes coffee", noteText: "Likes coffee" } }),
		).toMatch(/Change a note.*Likes coffee/);
	});

	it("falls back to plain wording when the note text is missing", () => {
		const q = describeApprovalQuestion({ toolName: "remember", input: { action: "forget", id: "m-1" } });
		expect(q).toContain("Forget");
		expect(q).not.toContain("remember");
	});

	it("explains why it asked and where the notes are", () => {
		const t = describeApprovalTouch(add);
		expect(t).toMatch(/file|web page/i);
		expect(t).toContain("Settings > Memory");
	});

	it("buttons are Save and Skip for memory, and unchanged for other tools", () => {
		expect(approvalButtonLabels("remember", { action: "add" })).toEqual({ approve: "Save", reject: "Skip" });
		expect(approvalButtonLabels("remember", { action: "forget" })).toEqual({ approve: "Forget it", reject: "Skip" });
		expect(approvalButtonLabels("run_commands", {})).toEqual({ approve: "Yes, do it", reject: "Don't do it" });
	});
});
