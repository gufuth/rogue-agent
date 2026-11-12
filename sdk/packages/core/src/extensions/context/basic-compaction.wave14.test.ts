// Wave 14, item 41: the dropped-work summary added after budgeting has a size
// ceiling, so compaction cannot hand back a transcript larger than it meant to.
import { describe, expect, it } from "vitest";
import {
	buildDroppedWorkSummaryBlock,
	MAX_PRESERVED_RESPONSE_CHARS,
	MAX_SUMMARY_LIST_ENTRIES,
} from "./basic-compaction";

const EMPTY_SUMMARY = {
	readFiles: [],
	editedFiles: [],
	commands: [],
	failedAttempts: [],
	unresolvedAttempts: [],
} as never;

describe("wave 14: basic compaction summary size", () => {
	it("keeps each preserved response under its ceiling", () => {
		const huge = "a".repeat(200_000);
		const block = buildDroppedWorkSummaryBlock(
			EMPTY_SUMMARY,
			[huge, huge, huge],
		);
		const text = (block as { text: string }).text;
		expect(text.length).toBeLessThan(MAX_PRESERVED_RESPONSE_CHARS * 3 + 5_000);
		expect(text).toContain("shortened");
	});

	it("leaves short responses whole", () => {
		const block = buildDroppedWorkSummaryBlock(
			EMPTY_SUMMARY,
			["short answer"],
		);
		expect((block as { text: string }).text).toContain("short answer");
		expect((block as { text: string }).text).not.toContain("shortened");
	});

	it("keeps only the latest entries of a very long command list", () => {
		const commands = Array.from({ length: 5_000 }, (_, i) => `command-${i} ${"z".repeat(1_000)}`);
		const block = buildDroppedWorkSummaryBlock(
			{ ...(EMPTY_SUMMARY as object), commands } as never,
			[],
		);
		const text = (block as { text: string }).text;
		expect(text).toContain("command-4999");
		expect(text).not.toContain("command-0 ");
		expect(text.length).toBeLessThan(MAX_SUMMARY_LIST_ENTRIES * 400);
	});
});
