import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	latestUndoable,
	readJournal,
	summarizeCompare,
	undoRestore,
	withRestoreSafety,
} from "./restore-safety";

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
	writeFileSync(join(repo, "a.txt"), "one\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
	// Uncommitted work the user has right now: one edit, one new file.
	writeFileSync(join(repo, "a.txt"), "one\ntwo (unsaved work)\n");
	writeFileSync(join(repo, "new.txt"), "brand new\n");
});

afterEach(() => {
	for (const dir of [repo, dataDir]) {
		if (dir.includes("rogue-restore-")) rmSync(dir, { recursive: true, force: true });
	}
});

const input = () => ({
	dataDir,
	cwd: repo,
	sessionId: "sess-1",
	checkpointRunCount: 1,
	mode: "files" as const,
});

/** Stands in for core's workspace restore: wipes the user's unsaved work. */
function fakeRestore() {
	writeFileSync(join(repo, "a.txt"), "one\n");
	rmSync(join(repo, "new.txt"));
}

describe("restore safety net", () => {
	it("one click puts files back exactly as they were before the restore", async () => {
		const { entry } = await withRestoreSafety(input(), async () => fakeRestore());
		expect(entry?.state).toBe("finished");
		expect(existsSync(join(repo, "new.txt"))).toBe(false);
		expect(latestUndoable(dataDir, repo)?.id).toBe(entry?.id);

		await undoRestore(dataDir, entry!.id);
		expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\ntwo (unsaved work)\n");
		expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("brand new\n");
		// Build 24: once undone there is nothing left to offer (Build 23 offered
		// to undo the undo, so the offer came back).
		expect(latestUndoable(dataDir, repo)).toBeUndefined();
	});

	it("still offers an undo that did not finish", async () => {
		const { entry } = await withRestoreSafety(input(), async () => fakeRestore());
		await undoRestore(dataDir, entry!.id);
		const entries = readJournal(dataDir);
		const undo = entries[entries.length - 1]!;
		expect(undo.mode).toBe("undo");
		// Simulate a crash during the undo: the entry never reached "finished".
		const { writeJournal } = await import("./restore-safety");
		writeJournal(dataDir, [
			...entries.slice(0, -1),
			{ ...undo, state: "started", finishedAt: undefined },
		]);
		expect(latestUndoable(dataDir, repo)?.id).toBe(undo.id);
	});

	it("does not touch the user's index or stash list", async () => {
		const stashBefore = git(repo, "stash", "list");
		const statusBefore = git(repo, "status", "--porcelain");
		await withRestoreSafety(input(), async () => undefined);
		expect(git(repo, "stash", "list")).toBe(stashBefore);
		expect(git(repo, "status", "--porcelain")).toBe(statusBefore);
	});

	it("a restore the app never finished (crash) is still offered and can be undone", async () => {
		// The work starts, wipes files, and never returns: the app died here.
		void withRestoreSafety(input(), () => {
			fakeRestore();
			return new Promise<never>(() => {});
		});
		// Wave 13: wait for the journal entry instead of a fixed 1.5 s. The
		// snapshot now also saves the staged index (more git steps), which is
		// slower on a busy PC.
		for (let i = 0; i < 100 && !latestUndoable(dataDir, repo); i++) {
			await new Promise((resolveWait) => setTimeout(resolveWait, 100));
		}
		const pending = latestUndoable(dataDir, repo);
		expect(pending?.state).toBe("started");
		await undoRestore(dataDir, pending!.id);
		expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("brand new\n");
	});

	it("refuses to undo when new commits were made since, and changes nothing", async () => {
		const { entry } = await withRestoreSafety(input(), async () => fakeRestore());
		writeFileSync(join(repo, "later.txt"), "later\n");
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "later work");
		const head = git(repo, "rev-parse", "HEAD");
		await expect(undoRestore(dataDir, entry!.id)).rejects.toThrow(/New commits/);
		expect(git(repo, "rev-parse", "HEAD")).toBe(head);
		expect(existsSync(join(repo, "later.txt"))).toBe(true);
	});

	it("journal survives as valid JSON and chat-only restores skip the snapshot", async () => {
		await withRestoreSafety({ ...input(), mode: "chat" }, async () => undefined);
		expect(readJournal(dataDir)).toEqual([]);
		await withRestoreSafety(input(), async () => undefined);
		expect(readJournal(dataDir)).toHaveLength(1);
	});
});

describe("summarizeCompare", () => {
	it("does not count CRLF against LF as changed lines", () => {
		const root = join(tmpdir(), "ws");
		const out = summarizeCompare(
			root,
			[
				{
					filePath: join(root, "notes.txt"),
					leftContent: "alpha\nbeta\n",
					rightContent: "alpha\r\nbeta\r\ngamma\r\n",
				},
			],
			() => true,
		);
		expect(out.files[0]).toMatchObject({ additions: 1, deletions: 0 });
	});

	it("labels files and counts line changes", () => {
		const root = join(tmpdir(), "ws");
		const out = summarizeCompare(
			root,
			[
				{ filePath: join(root, "src", "a.ts"), leftContent: "a\nb\n", rightContent: "a\nc\n" },
				{ filePath: join(root, "gone.ts"), leftContent: "x\n", rightContent: "" },
				{ filePath: join(root, "fresh.ts"), leftContent: "", rightContent: "y\n" },
			],
			(path) => !path.endsWith("gone.ts"),
		);
		expect(out.total).toBe(3);
		expect(out.files.map((file) => [file.path, file.status])).toEqual([
			["src/a.ts", "modified"],
			["gone.ts", "deleted"],
			["fresh.ts", "added"],
		]);
		expect(out.files[0]).toMatchObject({ additions: 1, deletions: 1 });
	});
});
