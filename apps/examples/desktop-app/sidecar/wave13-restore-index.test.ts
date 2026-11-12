import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { undoRestore, withRestoreSafety } from "./restore-safety";

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

let repo = "";
let dataDir = "";

beforeEach(() => {
	repo = mkdtempSync(join(tmpdir(), "rogue-restore-idx-repo-"));
	dataDir = mkdtempSync(join(tmpdir(), "rogue-restore-idx-data-"));
	git(repo, "init", "-q");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	git(repo, "config", "core.autocrlf", "false");
	writeFileSync(join(repo, "a.txt"), "base\n");
	writeFileSync(join(repo, "keep.txt"), "keep\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
});
afterEach(() => {
	for (const dir of [repo, dataDir]) {
		if (dir.includes("rogue-restore-idx-")) rmSync(dir, { recursive: true, force: true });
	}
});

const input = () => ({
	dataDir,
	cwd: repo,
	sessionId: "s",
	checkpointRunCount: 1,
	mode: "files" as const,
});

describe("wave 13, item 3: undo brings back the staged copy and the working copy separately", () => {
	it("stage A, edit to B, restore, undo: staged A and working B both return", async () => {
		writeFileSync(join(repo, "a.txt"), "A staged\n");
		git(repo, "add", "a.txt");
		writeFileSync(join(repo, "a.txt"), "B working\n");

		const { entry } = await withRestoreSafety(input(), async () => {
			git(repo, "reset", "-q", "--hard", "HEAD");
		});
		expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("base\n");

		await undoRestore(dataDir, entry!.id);
		expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("B working\n");
		expect(git(repo, "show", ":a.txt")).toBe("A staged\n");
		expect(git(repo, "status", "--porcelain").trim()).toBe("MM a.txt");
	});

	it("a newly staged file stays staged and an untouched index stays untouched", async () => {
		writeFileSync(join(repo, "new.txt"), "fresh\n");
		git(repo, "add", "new.txt");
		const { entry } = await withRestoreSafety(input(), async () => {
			git(repo, "reset", "-q", "--hard", "HEAD");
			git(repo, "clean", "-fdq");
		});
		await undoRestore(dataDir, entry!.id);
		expect(git(repo, "status", "--porcelain").trim()).toBe("A  new.txt");
	});
});
