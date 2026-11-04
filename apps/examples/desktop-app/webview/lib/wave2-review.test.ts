import { describe, expect, it } from "vitest";
import { summarizeFromHere } from "@/lib/checkpoint-restore";
import {
	commentAnchor,
	diffRows,
	formatCommentBatch,
	type LineComment,
} from "@/lib/diff-comments";
import type { FileChangeContent, FileChangeView } from "@/lib/file-changes";
import { buildReviewCard, flagsForPath } from "@/lib/review-card";

function change(over: Partial<FileChangeView>): FileChangeView {
	return {
		id: "c1",
		seq: 1,
		sessionId: "s",
		tool: "edit",
		path: "src/a.ts",
		op: "modify",
		beforeSize: 1,
		afterSize: 1,
		undoable: true,
		at: "2026-11-03T00:00:00Z",
		status: "applied",
		diskState: "matches_after",
		...over,
	};
}

const ok = (before: string | null, after: string | null): FileChangeContent => ({
	result: "ok",
	before,
	after,
});

describe("review card (R1)", () => {
	it("groups edits by file and totals lines", () => {
		const card = buildReviewCard(
			[
				change({ id: "a", seq: 1, path: "src/a.ts", op: "create" }),
				change({ id: "b", seq: 2, path: "src/a.ts" }),
				change({ id: "c", seq: 3, path: "src/b.ts" }),
			],
			new Map([
				["a", ok(null, "x\ny\n")],
				["b", ok("x\ny\n", "x\ny\nz\n")],
				["c", ok("1\n2\n", "1\n")],
			]),
		);
		expect(card.files).toHaveLength(2);
		expect(card.files[0]).toMatchObject({ created: true, edits: 2, additions: 3, deletions: 0 });
		expect(card.files[1]).toMatchObject({ created: false, additions: 0, deletions: 1 });
		expect(card.headline).toBe(
			"Changed 2 files (1 new, 1 edited): 3 lines added, 1 removed.",
		);
	});

	it("ignores undone changes", () => {
		const card = buildReviewCard([change({ status: "reverted" })], new Map());
		expect(card.files).toHaveLength(0);
		expect(card.headline).toContain("has not changed any files");
	});

	it("flags secrets, dependencies, pipelines, deletes, interrupted and later edits", () => {
		expect(flagsForPath("app/.env.local")[0].kind).toBe("secret");
		expect(flagsForPath("C:\\p\\package.json")[0].kind).toBe("dependencies");
		expect(flagsForPath(".github/workflows/ci.yml")[0].kind).toBe("pipeline");
		const card = buildReviewCard(
			[
				change({ id: "d", path: "old.ts", op: "delete" }),
				change({ id: "u", seq: 2, path: "z.ts", status: "uncertain" }),
				change({ id: "m", seq: 3, path: "y.ts", diskState: "modified" }),
			],
			new Map(),
		);
		const kinds = card.flags.map((f) => f.kind).sort();
		expect(kinds).toEqual(["deleted", "edited_after", "interrupted"]);
		expect(card.headline).toContain("3 things worth a look");
	});

	it("flags a very large change once", () => {
		const big = Array.from({ length: 250 }, (_, i) => `l${i}`).join("\n");
		const card = buildReviewCard([change({})], new Map([["c1", ok("", big)]]));
		expect(card.flags.filter((f) => f.kind === "big")).toHaveLength(1);
	});
});

describe("diff comments (R2)", () => {
	it("numbers added, removed and unchanged lines", () => {
		const rows = diffRows("a\nb\nc\n", "a\nB\nc\nd\n");
		expect(rows.map((r) => `${r.kind}:${r.text}`)).toEqual([
			"ctx:a",
			"del:b",
			"add:B",
			"ctx:c",
			"add:d",
		]);
		expect(commentAnchor(rows[1])).toEqual({ side: "old", line: 2 });
		expect(commentAnchor(rows[2])).toEqual({ side: "new", line: 2 });
		expect(commentAnchor(rows[4])).toEqual({ side: "new", line: 4 });
	});

	it("treats a created file as all additions", () => {
		const rows = diffRows(null, "x\ny\n");
		expect(rows.every((r) => r.kind === "add")).toBe(true);
		expect(rows.map((r) => r.newNo)).toEqual([1, 2]);
	});

	it("batches comments into one message grouped by file", () => {
		const comments: LineComment[] = [
			{ id: "1", path: "src/b.ts", side: "new", line: 9, lineText: "const x = 1;", text: "Why a constant?" },
			{ id: "2", path: "src/a.ts", side: "new", line: 5, lineText: "foo()", text: "Add error handling" },
			{ id: "3", path: "src/a.ts", side: "old", line: 2, lineText: "bar()", text: "  " },
			{ id: "4", path: "src/a.ts", side: "new", line: 1, lineText: "import x", text: "Unused" },
		];
		const text = formatCommentBatch(comments);
		expect(text).toContain("have 3 comments");
		expect(text.indexOf("src/b.ts")).toBeLessThan(text.indexOf("src/a.ts"));
		expect(text.indexOf("line 1")).toBeLessThan(text.indexOf("line 5"));
		expect(text).not.toContain("bar()");
		expect(formatCommentBatch([])).toBe("");
	});
});

describe("summarize from here (R5)", () => {
	const msgs = [
		{ role: "user", content: "Build the page" },
		{ role: "assistant", content: "Done, page built." },
		{ role: "user", content: "Now add a footer" },
		{ role: "tool", content: "ignored" },
		{ role: "assistant", content: "Footer added." },
	];
	it("digests asks and last answers after the checkpoint prompt", () => {
		const text = summarizeFromHere(msgs, 0);
		expect(text).toContain("1. I asked: Now add a footer");
		expect(text).toContain("You answered: Footer added.");
		expect(text).not.toContain("Build the page");
	});
	it("is empty when nothing came after", () => {
		expect(summarizeFromHere(msgs, 4)).toBe("");
	});
});
