import { describe, expect, it } from "vitest";
import { reconcileDiffsWithWorkspace } from "./checkpoint-restore";

const diff = (path: string, additions: number, deletions: number) => ({
	path,
	additions,
	deletions,
	hunks: [],
});

describe("reconcileDiffsWithWorkspace (Build 24)", () => {
	it("drops edits a files restore took back and recounts the rest from the real files", () => {
		const log = [diff("src/a.ts", 10, 2), diff("src/b.ts", 4, 0)];
		const result = reconcileDiffsWithWorkspace(log, {
			files: [
				{ path: "src/a.ts", status: "modified", additions: 3, deletions: 1 },
			],
		});
		expect(result.fileDiffs.map((file) => file.path)).toEqual(["src/a.ts"]);
		expect(result.summary).toEqual({ additions: 3, deletions: 1 });
	});

	it("reads zero when the restore took everything back", () => {
		const result = reconcileDiffsWithWorkspace([diff("a.txt", 5, 5)], { files: [] });
		expect(result.fileDiffs).toEqual([]);
		expect(result.summary).toEqual({ additions: 0, deletions: 0 });
	});

	it("matches Windows and absolute paths, and leaves out files the agent never touched", () => {
		const result = reconcileDiffsWithWorkspace(
			[diff("C:\\work\\repo\\src\\A.ts", 1, 0)],
			{
				files: [
					{ path: "src/a.ts", status: "modified", additions: 2, deletions: 0 },
					{ path: "notes.md", status: "added", additions: 9, deletions: 0 },
				],
			},
		);
		expect(result.summary).toEqual({ additions: 2, deletions: 0 });
		expect(result.fileDiffs).toHaveLength(1);
	});
});

describe("wave 10, item 10: samePath compares full paths", () => {
	const diff = (path: string) => ({ path, additions: 1, deletions: 0 });
	const file = (path: string) =>
		({ path, status: "modified", additions: 5, deletions: 2 }) as never;

	it("does not match two different folders that share a file name", () => {
		const out = reconcileDiffsWithWorkspace([diff("src/a.ts")], {
			files: [file("lib/src/a.ts")],
		});
		expect(out.fileDiffs).toHaveLength(0);
		const absolute = reconcileDiffsWithWorkspace([diff("/p/a.ts")], {
			files: [file("/x/p/a.ts")],
		});
		expect(absolute.fileDiffs).toHaveLength(0);
	});

	it("still matches a relative path to the same file given as an absolute one", () => {
		const out = reconcileDiffsWithWorkspace([diff("src/a.ts")], {
			files: [file("C:/proj/src/a.ts".replaceAll("/", "\\"))],
		});
		expect(out.fileDiffs).toHaveLength(1);
	});

	it("matches the same path with different dots and slashes", () => {
		const out = reconcileDiffsWithWorkspace([diff("./src/../src/a.ts")], {
			files: [file("src/a.ts".replaceAll("/", "\\"))],
		});
		expect(out.fileDiffs).toHaveLength(1);
	});
});
