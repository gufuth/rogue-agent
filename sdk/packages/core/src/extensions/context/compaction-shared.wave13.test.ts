import type { MessageWithMetadata } from "@cline/shared";
import { describe, expect, it } from "vitest";
import {
	extractFileOps,
	formatToolActivitySummary,
	hasToolActivity,
	summarizeToolActivity,
} from "./compaction-shared";

/**
 * Wave 13 item 19a: tool activity in a compaction summary is joined to its
 * results by id. A denied write or a failed command must never be listed as
 * completed work.
 */
function transcript(): MessageWithMetadata[] {
	return [
		{
			id: "a1",
			role: "assistant",
			content: [
				{
					type: "tool_use",
					id: "edit-ok",
					name: "editor",
					input: { path: "/repo/ok.ts" },
				},
				{
					type: "tool_use",
					id: "edit-denied",
					name: "editor",
					input: { path: "/repo/denied.ts" },
				},
				{
					type: "tool_use",
					id: "edit-lost",
					name: "editor",
					input: { path: "/repo/lost.ts" },
				},
				{
					type: "tool_use",
					id: "cmd-ok",
					name: "run_commands",
					input: { commands: ["npm test"] },
				},
				{
					type: "tool_use",
					id: "cmd-failed",
					name: "run_commands",
					input: { commands: ["rm -rf build"] },
				},
				{
					type: "tool_use",
					id: "cmd-lost",
					name: "run_commands",
					input: { commands: ["deploy --prod"] },
				},
				{
					type: "tool_use",
					id: "read-bad",
					name: "read_files",
					input: { files: [{ path: "/repo/missing.ts" }] },
				},
			],
		},
		{
			id: "t1",
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "edit-ok",
					name: "editor",
					content: "+10: changed",
				},
				{
					type: "tool_result",
					tool_use_id: "edit-denied",
					name: "editor",
					content: "User denied the edit",
					is_error: true,
				},
				{
					type: "tool_result",
					tool_use_id: "cmd-ok",
					name: "run_commands",
					content: "ok",
				},
				{
					type: "tool_result",
					tool_use_id: "cmd-failed",
					name: "run_commands",
					content: "permission denied",
					is_error: true,
				},
				{
					type: "tool_result",
					tool_use_id: "read-bad",
					name: "read_files",
					content: "ENOENT",
					is_error: true,
				},
			],
		},
	];
}

describe("summarizeToolActivity joins calls to results by id", () => {
	it("lists only successful work under edited files and commands", () => {
		const summary = summarizeToolActivity(transcript());
		expect(summary.editedFiles).toEqual(["/repo/ok.ts:10-10"]);
		expect(summary.commands).toEqual(["npm test"]);
		expect(summary.readFiles).toEqual([]);
	});

	it("keeps failed and unresolved attempts in their own lists", () => {
		const summary = summarizeToolActivity(transcript());
		const failed = summary.failedAttempts.join("\n");
		expect(failed).toContain("/repo/denied.ts");
		expect(failed).toContain("rm -rf build");
		expect(failed).toContain("/repo/missing.ts");
		const unresolved = summary.unresolvedAttempts.join("\n");
		expect(unresolved).toContain("/repo/lost.ts");
		expect(unresolved).toContain("deploy --prod");
		expect(hasToolActivity(summary)).toBe(true);
	});

	it("never labels a failed or unresolved attempt as edited or ran", () => {
		const text = formatToolActivitySummary(summarizeToolActivity(transcript()));
		const section = (heading: string) => {
			const start = text.indexOf(`${heading}:`);
			expect(start).toBeGreaterThanOrEqual(0);
			const next = text.indexOf("\n\n", start);
			return text.slice(start, next < 0 ? undefined : next);
		};
		const edited = section("Files edited");
		const ran = section("Commands ran");
		expect(edited).toContain("/repo/ok.ts");
		expect(edited).not.toContain("denied.ts");
		expect(edited).not.toContain("lost.ts");
		expect(ran).toContain("npm test");
		expect(ran).not.toContain("rm -rf build");
		expect(ran).not.toContain("deploy --prod");
		// The attempts are still visible, under honest headings.
		expect(text).toMatch(/failed/i);
		expect(text).toMatch(/denied\.ts/);
		expect(text).toMatch(/no result|unknown|unresolved/i);
	});

	it("omits the extra headings when everything succeeded", () => {
		const messages = transcript().slice(0, 1).concat([
			{
				id: "t-all",
				role: "user",
				content: [
					"edit-ok",
					"edit-denied",
					"edit-lost",
					"cmd-ok",
					"cmd-failed",
					"cmd-lost",
					"read-bad",
				].map((id) => ({
					type: "tool_result" as const,
					tool_use_id: id,
					name: "tool",
					content: "fine",
				})),
			},
		]);
		const text = formatToolActivitySummary(summarizeToolActivity(messages));
		expect(text).not.toMatch(/failed/i);
		expect(text).not.toMatch(/unresolved|no result/i);
	});
});

describe("extractFileOps only reports files whose edit succeeded", () => {
	it("drops denied and unresolved edits from modifiedFiles", () => {
		const ops = extractFileOps(transcript());
		expect(ops.modifiedFiles).toEqual(["/repo/ok.ts"]);
	});
});
