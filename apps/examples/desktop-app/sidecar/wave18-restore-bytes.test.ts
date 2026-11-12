import { execFileSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withRestoreSafety } from "./restore-safety";

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

let repo = "";
let dataDir = "";

beforeEach(() => {
	repo = mkdtempSync(join(tmpdir(), "rogue-restore-repo-"));
	dataDir = mkdtempSync(join(tmpdir(), "rogue-restore-data-"));
	git(repo, "init", "-q");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	// The way many Windows machines are set up.
	git(repo, "config", "core.autocrlf", "true");
	writeFileSync(join(repo, "notes.md"), "one\r\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
});

afterEach(() => {
	for (const dir of [repo, dataDir]) {
		if (dir.includes("rogue-restore-")) rmSync(dir, { recursive: true, force: true });
	}
});

describe("wave 18, f21: a restore leaves files it was not asked to touch exactly as they were", () => {
	it("an LF file outside the restore set keeps its bytes and modified time", async () => {
		const lfText = "buy milk\nbuy eggs\n";
		const todo = join(repo, "todo.md");
		writeFileSync(todo, lfText);
		const old = new Date("2026-01-02T03:04:05Z");
		utimesSync(todo, old, old);
		const sizeBefore = statSync(todo).size;

		// What the core does: wipe untracked files, then bring them back from the
		// checkpoint with git, which converts line endings under autocrlf=true.
		const keep = git(repo, "stash", "push", "-u", "-q", "-m", "checkpoint");
		void keep;
		git(repo, "-c", "core.autocrlf=false", "stash", "apply", "-q");
		writeFileSync(todo, lfText);
		utimesSync(todo, old, old);
		writeFileSync(join(repo, "notes.md"), "one\r\ntwo\r\n");

		await withRestoreSafety(
			{ dataDir, cwd: repo, sessionId: "s", checkpointRunCount: 1, mode: "files" },
			async () => {
				git(repo, "reset", "--hard", "-q");
				git(repo, "clean", "-fdq");
				git(repo, "stash", "apply", "-q");
			},
		);

		expect(readFileSync(todo, "utf8")).toBe(lfText);
		expect(statSync(todo).size).toBe(sizeBefore);
		expect(Math.abs(statSync(todo).mtimeMs - old.getTime())).toBeLessThan(2000);
	});

	it("a file the restore really changes is still restored", async () => {
		writeFileSync(join(repo, "notes.md"), "one\r\ntwo\r\nthree\r\n");
		await withRestoreSafety(
			{ dataDir, cwd: repo, sessionId: "s", checkpointRunCount: 1, mode: "files" },
			async () => {
				writeFileSync(join(repo, "notes.md"), "one\r\n");
			},
		);
		expect(readFileSync(join(repo, "notes.md"), "utf8")).toBe("one\r\n");
	});
});
