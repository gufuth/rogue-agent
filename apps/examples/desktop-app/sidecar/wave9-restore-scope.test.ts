import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { undoRestore, withRestoreSafety } from "./restore-safety";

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
	mkdirSync(join(repo, "app"));
	mkdirSync(join(repo, "other"));
	writeFileSync(join(repo, "app", "a.txt"), "one\n");
	writeFileSync(join(repo, "other", "b.txt"), "sibling one\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
});

afterEach(() => {
	for (const dir of [repo, dataDir]) {
		if (dir.includes("rogue-restore-")) rmSync(dir, { recursive: true, force: true });
	}
});

describe("wave 9, item 1: undoing a restore stays inside the workspace folder", () => {
	it("a modified sibling folder survives restore then undo", async () => {
		// The workspace is the app/ subfolder. The person also has unsaved work in
		// other/, which the restore never touches.
		writeFileSync(join(repo, "app", "a.txt"), "one\ntwo (unsaved work)\n");
		writeFileSync(join(repo, "other", "b.txt"), "sibling one\nsibling edit\n");
		writeFileSync(join(repo, "other", "fresh.txt"), "sibling new file\n");
		const cwd = join(repo, "app");

		const { entry } = await withRestoreSafety(
			{ dataDir, cwd, sessionId: "s", checkpointRunCount: 1, mode: "files" },
			async () => {
				writeFileSync(join(repo, "app", "a.txt"), "one\n");
			},
		);
		await undoRestore(dataDir, entry!.id);

		expect(readFileSync(join(repo, "app", "a.txt"), "utf8")).toBe("one\ntwo (unsaved work)\n");
		expect(readFileSync(join(repo, "other", "b.txt"), "utf8")).toBe("sibling one\nsibling edit\n");
		expect(readFileSync(join(repo, "other", "fresh.txt"), "utf8")).toBe("sibling new file\n");
	});
});
