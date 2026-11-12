import { describe, expect, it } from "vitest";
import type { FileChangeView } from "@/lib/file-changes";
import { loadJournalState } from "./journal-diff-summary";

// Wave 13, item 20: a content read that fails once must not be remembered as
// the answer. The next refresh asks again.

const change: FileChangeView = {
	id: "c1",
	seq: 0,
	sessionId: "s1",
	tool: "editor",
	path: "a.txt",
	op: "modify",
	beforeSize: 0,
	afterSize: 0,
	undoable: true,
	at: "t",
	status: "applied",
	diskState: "matches_after",
};

describe("journal diff summary after a failed content read", () => {
	it("asks again next time instead of caching the failure", async () => {
		let fail = true;
		const client = {
			list: async () => ({ enabled: true, changes: [change] }),
			content: async () => {
				if (fail) throw new Error("sidecar busy");
				return {
					result: "ok" as const,
					before: "a\nb\n",
					after: "a\nb\nc\nd\n",
					binary: false,
					truncated: false,
				};
			},
		};
		const cache = new Map();
		const first = await loadJournalState(client as never, "s1", cache);
		expect(first.incomplete).toBe(true);
		expect(cache.size).toBe(0);
		fail = false;
		const second = await loadJournalState(client as never, "s1", cache);
		expect(second.summary).toEqual({ additions: 2, deletions: 0 });
		expect(second.incomplete).toBe(false);
	});
});
