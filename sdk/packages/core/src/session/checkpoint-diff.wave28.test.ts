import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildCheckpointWorkspaceDiff,
	type CheckpointGitRunner,
	realCheckpointGitRunner,
} from "./checkpoint-diff";

function git(cwd: string, args: string[]): string {
	return execFileSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

// Wave 28 (f33): the restore dialog sat on "Checking files..." for 2-3 minutes
// on a turn that changed 6000 files, because every changed file was read
// (git show + disk read) before the first 200 rows were shown. The list of
// changed files must come from a few git commands, and contents must only be
// read for the rows that are actually shown.
describe("checkpoint compare on a very large turn (wave 28)", () => {
	let dir = "";
	let checkpointRef = "";
	const FILES = 6000;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "core-checkpoint-w28-"));
		git(dir, ["init"]);
		git(dir, ["config", "user.name", "Cline Test"]);
		git(dir, ["config", "user.email", "cline@example.com"]);
		git(dir, ["config", "core.autocrlf", "false"]);
		writeFileSync(join(dir, "tracked.txt"), "base\n", "utf8");
		writeFileSync(join(dir, "gone.txt"), "will be deleted\n", "utf8");
		git(dir, ["add", "."]);
		git(dir, ["commit", "-m", "initial"]);
		checkpointRef = git(dir, ["rev-parse", "HEAD"]);
		mkdirSync(join(dir, "bulk"));
		for (let i = 0; i < FILES; i++) {
			writeFileSync(join(dir, "bulk", `f${String(i).padStart(5, "0")}.txt`), `line ${i}\n`, "utf8");
		}
		writeFileSync(join(dir, "tracked.txt"), "changed\n", "utf8");
		rmSync(join(dir, "gone.txt"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function counting(): { runner: CheckpointGitRunner; calls: string[][] } {
		const calls: string[][] = [];
		const runner: CheckpointGitRunner = {
			run: (cwd, args) => {
				calls.push(args);
				return realCheckpointGitRunner.run(cwd, args);
			},
			runWithInput: (cwd, args, input) => {
				calls.push(args);
				return realCheckpointGitRunner.runWithInput(cwd, args, input);
			},
		};
		return { runner, calls };
	}

	it("lists thousands of changed files with a handful of git commands and reads only the shown rows", async () => {
		const { runner, calls } = counting();
		const started = Date.now();
		const diffs = await buildCheckpointWorkspaceDiff(
			dir,
			{ ref: checkpointRef, createdAt: Date.now(), runCount: 1, kind: "commit" },
			{ maxContentFiles: 200, git: runner },
		);
		const seconds = (Date.now() - started) / 1000;

		// every changed file is counted: 3000 new + tracked.txt changed + gone.txt deleted
		expect(diffs).toHaveLength(FILES + 2);
		// the first 200 rows carry real contents
		const withContent = diffs.filter((d) => !d.contentSkipped);
		expect(withContent).toHaveLength(200);
		expect(diffs.slice(0, 200).every((d) => !d.contentSkipped)).toBe(true);
		// bulk/ sorts before tracked.txt, so tracked.txt is past row 200: listed, not read
		const tracked = diffs.find((d) => d.filePath.endsWith("tracked.txt"));
		expect(tracked).toMatchObject({ contentSkipped: true });
		expect(diffs[0]).toMatchObject({ leftContent: "", rightContent: "line 0\n" });
		// rows past 200 have no contents read
		expect(diffs[400]).toMatchObject({ leftContent: "", rightContent: "", contentSkipped: true });
		// few git commands for the list; per-file reads only for the shown rows
		const shows = calls.filter((a) => a[0] === "show").length;
		expect(shows).toBeLessThanOrEqual(2 * 200);
		expect(calls.length - shows).toBeLessThanOrEqual(12);
		expect(seconds).toBeLessThan(15);
	});

	it("without a limit it still reads every file, as before", async () => {
		// kept small: reading everything is the slow path on purpose
		rmSync(join(dir, "bulk"), { recursive: true, force: true });
		mkdirSync(join(dir, "bulk"));
		for (let i = 0; i < 30; i++) {
			writeFileSync(join(dir, "bulk", `f${String(i).padStart(5, "0")}.txt`), `line ${i}\n`, "utf8");
		}
		const diffs = await buildCheckpointWorkspaceDiff(dir, {
			ref: checkpointRef,
			createdAt: Date.now(),
			runCount: 1,
			kind: "commit",
		});
		expect(diffs).toHaveLength(32);
		expect(diffs.every((d) => !d.contentSkipped)).toBe(true);
		const one = diffs.find((d) => d.filePath.endsWith("f00007.txt"));
		expect(one).toBeDefined();
		expect(one).toMatchObject({ leftContent: "", rightContent: "line 7\n" });
	});

	it("an empty new file is not a change and an unchanged file is not listed", async () => {
		writeFileSync(join(dir, "empty.txt"), "", "utf8");
		const diffs = await buildCheckpointWorkspaceDiff(
			dir,
			{ ref: checkpointRef, createdAt: Date.now(), runCount: 1, kind: "commit" },
			{ maxContentFiles: 200 },
		);
		expect(diffs.find((d) => d.filePath.endsWith("empty.txt"))).toBeUndefined();
		expect(diffs).toHaveLength(FILES + 2);
	});
});
