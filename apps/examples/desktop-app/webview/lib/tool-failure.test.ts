import { describe, expect, it } from "vitest";
import { buildToolPayloadString } from "../hooks/chat-session/helpers";
import { parseToolPayload } from "../components/views/chat/messages/tool-summaries";
import { toolOutputFailure } from "./tool-failure";

// Shape copied from a real session log of the editor tool failing
// (sandbox_live/qwen/calc.py, 2026-10-25): the failure sits inside `output`.
const FAILED_EDIT_OUTPUT = {
	query: "edit:C:/work/calc.py",
	result: "",
	error:
		"Editor operation failed: No replacement performed: text not found in C:\work\calc.py.",
	success: false,
};

describe("tool failure detection", () => {
	it("reads a failure from success:false + error", () => {
		expect(toolOutputFailure(FAILED_EDIT_OUTPUT)).toContain("text not found");
	});

	it("ignores successes, arrays, strings and failures without text", () => {
		expect(toolOutputFailure({ success: true, result: "ok" })).toBeUndefined();
		expect(toolOutputFailure([{ success: false, error: "x" }])).toBeUndefined();
		expect(toolOutputFailure("error")).toBeUndefined();
		expect(toolOutputFailure({ success: false })).toBeUndefined();
		expect(toolOutputFailure(null)).toBeUndefined();
	});

	it("the live payload for a failed edit is marked as an error", () => {
		const payload = JSON.parse(
			buildToolPayloadString({
				toolName: "editor",
				input: { path: "calc.py", old_text: "a", new_text: "b" },
				output: FAILED_EDIT_OUTPUT,
			}),
		);
		expect(payload.isError).toBe(true);
		expect(String(payload.result)).toContain("text not found");
	});

	it("an already-stored failed edit payload is read back as an error", () => {
		const stored = JSON.stringify({
			toolName: "editor",
			input: { path: "calc.py", old_text: "a", new_text: "b" },
			result: FAILED_EDIT_OUTPUT,
			isError: false,
		});
		expect(parseToolPayload(stored)?.isError).toBe(true);
	});

	it("a successful edit stays a success", () => {
		const stored = JSON.stringify({
			toolName: "editor",
			input: { path: "calc.py" },
			result: { success: true, result: "Edited calc.py" },
			isError: false,
		});
		expect(parseToolPayload(stored)?.isError).toBe(false);
	});
});

describe("failed edit presentation", () => {
	it("shows Edit failed with no +N -N and keeps the error text", async () => {
		const { buildToolPresentation } = await import(
			"../components/views/chat/messages/tool-summaries"
		);
		const content = buildToolPayloadString({
			toolName: "editor",
			input: { path: "calc.py", old_text: "a = 1", new_text: "a = 2" },
			output: FAILED_EDIT_OUTPUT,
		});
		const { summary, payload } = buildToolPresentation({
			id: "m1",
			sessionId: "s1",
			role: "tool",
			content,
			createdAt: 1,
			meta: { toolName: "editor", hookEventName: "tool_call_end" },
		});
		expect(payload?.isError).toBe(true);
		expect(summary.label).toBe("Edit failed calc.py");
		expect(summary.diff).toBeUndefined();
		expect(summary.errorText).toContain("text not found");
	});
});
