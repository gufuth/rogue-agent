import { describe, expect, it, vi } from "vitest";
import type { FileChangeView } from "@/lib/file-changes";
import {
	lineDelta,
	loadJournalDiffSummary,
	summarizeJournal,
} from "./journal-diff-summary";

const change = (over: Partial<FileChangeView>): FileChangeView => ({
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
	...over,
});

describe("lineDelta", () => {
	it("counts a created file as additions only", () => {
		expect(lineDelta(null, "ALPHA")).toEqual({ additions: 1, deletions: 0 });
	});
	it("counts an appended line as one addition", () => {
		expect(lineDelta("BRAVO\n", "BRAVO\nBRAVO-EDITED\n")).toEqual({
			additions: 1,
			deletions: 0,
		});
	});
	it("counts replaced and removed lines", () => {
		expect(lineDelta("a\nb\nc", "a\nx\nc")).toEqual({ additions: 1, deletions: 1 });
		expect(lineDelta("a\nb", "")).toEqual({ additions: 0, deletions: 2 });
	});
	it("treats CRLF like LF", () => {
		expect(lineDelta("a\r\nb\r\n", "a\nb\n")).toEqual({ additions: 0, deletions: 0 });
	});
});

describe("journal summary follows undo", () => {
	const contents: Record<string, { before: string | null; after: string }> = {
		a: { before: null, after: "ALPHA" },
		b: { before: null, after: "BRAVO" },
		e: { before: "BRAVO\n", after: "BRAVO\nBRAVO-EDITED\n" },
	};
	const client = (changes: FileChangeView[]) => ({
		list: vi.fn(async () => ({ enabled: true, changes })),
		content: vi.fn(async (_s: string, id: string) => ({
			result: "ok" as const,
			binary: false,
			...contents[id],
		})),
	});

	it("shows +3 -0 for the live example, then 0 and 0 once everything is undone", async () => {
		const cache = new Map();
		const live = [
			change({ id: "a", seq: 0, op: "create" }),
			change({ id: "b", seq: 1, op: "create" }),
			change({ id: "e", seq: 2 }),
		];
		expect(await loadJournalDiffSummary(client(live), "s1", cache)).toEqual({
			additions: 3,
			deletions: 0,
		});
		const undone = live.map((c) => ({ ...c, status: "reverted" as const }));
		const c2 = client(undone);
		expect(await loadJournalDiffSummary(c2, "s1", cache)).toEqual({
			additions: 0,
			deletions: 0,
		});
		// Nothing was re-fetched for the undone changes.
		expect(c2.content).not.toHaveBeenCalled();
	});

	it("counts only the changes still in effect after a partial undo", async () => {
		const cache = new Map();
		const partial = [
			change({ id: "a", seq: 0, op: "create" }),
			change({ id: "b", seq: 1, op: "create", status: "reverted" }),
			change({ id: "e", seq: 2, status: "reverted" }),
		];
		expect(await loadJournalDiffSummary(client(partial), "s1", cache)).toEqual({
			additions: 1,
			deletions: 0,
		});
	});

	it("returns null (keep the old figure) when the journal is empty or off", async () => {
		expect(await loadJournalDiffSummary(client([]), "s1", new Map())).toBeNull();
		const off = {
			list: vi.fn(async () => ({ enabled: false, changes: [] })),
			content: vi.fn(),
		};
		expect(await loadJournalDiffSummary(off as never, "s1", new Map())).toBeNull();
	});

	it("summarizeJournal asks for content it has not counted", () => {
		expect(summarizeJournal([change({ id: "z" })], new Map())).toBe("needs_content");
		expect(summarizeJournal([], new Map())).toBeNull();
	});
});
