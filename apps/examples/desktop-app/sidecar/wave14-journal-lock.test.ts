// Wave 14, item 15: the restore journal is updated under a lock that other
// app processes respect, so two restores cannot overwrite each other's entry.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	acquireJournalLock,
	journalLockPath,
	readJournal,
	upsert,
} from "./restore-safety";

const entry = (id: string) =>
	({
		id,
		sessionId: "s",
		cwd: "c",
		state: "finished",
		mode: "files",
		startedAt: 1,
	}) as never;

describe("wave 14: restore journal lock", () => {
	it("a second holder is refused while the first holds the lock", () => {
		const dir = mkdtempSync(join(tmpdir(), "ra-jl-"));
		const release = acquireJournalLock(dir, { waitMs: 50 });
		expect(() => acquireJournalLock(dir, { waitMs: 50 })).toThrow(/busy/);
		release();
		expect(existsSync(journalLockPath(dir))).toBe(false);
		acquireJournalLock(dir, { waitMs: 50 })();
	});

	it("a lock left behind by a dead process is taken over", () => {
		const dir = mkdtempSync(join(tmpdir(), "ra-jl-"));
		mkdirSync(journalLockPath(dir), { recursive: true });
		const old = new Date(Date.now() - 60_000);
		utimesSync(journalLockPath(dir), old, old);
		acquireJournalLock(dir, { waitMs: 50 })();
	});

	it("an update waits for the lock instead of writing over it, and frees it after", () => {
		const dir = mkdtempSync(join(tmpdir(), "ra-jl-"));
		mkdirSync(journalLockPath(dir), { recursive: true });
		// Another process holds a fresh lock: the update must not write.
		expect(() => upsert(dir, entry("a"), { waitMs: 50 })).toThrow(/busy/);
		expect(readJournal(dir)).toEqual([]);
		// Once it is free the update goes through and the lock is gone.
		utimesSync(journalLockPath(dir), new Date(0), new Date(0));
		upsert(dir, entry("a"), { waitMs: 50 });
		upsert(dir, entry("b"), { waitMs: 50 });
		expect(readJournal(dir).map((e) => e.id)).toEqual(["a", "b"]);
		expect(existsSync(journalLockPath(dir))).toBe(false);
	});
});
