/**
 * Safety net for checkpoint restores (Rogue Agent).
 *
 * Before a restore touches workspace files, the current files (tracked and
 * untracked, ignored files left alone) are saved as a git commit behind a
 * private ref, and a journal entry is written to disk. The entry says
 * "started" until the restore returns. So:
 *
 * - a finished restore can be undone in one click (files go back exactly as
 *   they were before it), and
 * - a restore the app never finished (crash, power loss) still leaves the
 *   snapshot and a "started" entry, which the app offers to undo on reopen.
 *
 * The user's own index, stash list and branches are never touched by the
 * snapshot: it is built with a throwaway index file.
 */
import { execFile as execFileCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const JOURNAL_LIMIT = 30;
/** Keep file bytes exact (no line-ending rewrites) in the snapshot and on undo. */
const RAW_BYTES = ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];

export type RestoreMode = "both" | "files" | "chat";

export type RestoreJournalEntry = {
	id: string;
	cwd: string;
	sessionId: string;
	checkpointRunCount: number;
	mode: RestoreMode | "undo";
	/** Commit holding the workspace files as they were just before the restore. */
	snapshot: string;
	ref: string;
	/** HEAD before the restore. */
	headBefore: string;
	/** HEAD once the restore finished (a files restore can move HEAD back). */
	headAfter?: string;
	startedAt: string;
	finishedAt?: string;
	state: "started" | "finished" | "failed" | "undone";
	error?: string;
};

async function git(
	cwd: string,
	args: string[],
	env?: NodeJS.ProcessEnv,
): Promise<string> {
	const { stdout } = await execFile("git", ["-C", cwd, ...args], {
		windowsHide: true,
		maxBuffer: 64 * 1024 * 1024,
		encoding: "utf8",
		env: env ? { ...process.env, ...env } : process.env,
	});
	return stdout.trim();
}

async function optionalGit(cwd: string, args: string[]): Promise<string> {
	try {
		return await git(cwd, args);
	} catch {
		return "";
	}
}

export function workspaceKey(cwd: string): string {
	return resolve(cwd).toLowerCase();
}

/**
 * Saves every non-ignored file in the worktree as a commit (parent: HEAD)
 * under refs/rogue/before-restore/<id>, without touching the real index.
 */
export async function snapshotWorkspace(
	cwd: string,
	id: string,
	label: string,
): Promise<{ commit: string; ref: string; head: string }> {
	if ((await git(cwd, ["rev-parse", "--is-inside-work-tree"])) !== "true") {
		throw new Error(`${cwd} is not a git repository`);
	}
	const head = await optionalGit(cwd, ["rev-parse", "--verify", "HEAD"]);
	const indexFile = join(tmpdir(), `rogue-restore-index-${id}`);
	const env = { GIT_INDEX_FILE: indexFile };
	try {
		if (head) await git(cwd, ["read-tree", head], env);
		await git(cwd, [...RAW_BYTES, "add", "-A", "--", "."], env);
		const tree = await git(cwd, ["write-tree"], env);
		const commit = await git(
			cwd,
			[
				"-c",
				"user.name=Rogue Agent",
				"-c",
				"user.email=rogue-agent@localhost",
				"commit-tree",
				tree,
				...(head ? ["-p", head] : []),
				"-m",
				label,
			],
		);
		const ref = `refs/rogue/before-restore/${id}`;
		await git(cwd, ["update-ref", ref, commit]);
		return { commit, ref, head };
	} finally {
		rmSync(indexFile, { force: true });
	}
}

// ---- journal ----

export function journalPath(dataDir: string): string {
	return join(dataDir, "restore-journal.json");
}

export function readJournal(dataDir: string): RestoreJournalEntry[] {
	const path = journalPath(dataDir);
	if (!existsSync(path)) return [];
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
		return Array.isArray(parsed) ? (parsed as RestoreJournalEntry[]) : [];
	} catch {
		return [];
	}
}

/** Write-then-rename so a crash never leaves a half-written journal. */
export function writeJournal(
	dataDir: string,
	entries: RestoreJournalEntry[],
): void {
	const path = journalPath(dataDir);
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(entries.slice(-JOURNAL_LIMIT), null, 2));
	renameSync(tmp, path);
}

function upsert(dataDir: string, entry: RestoreJournalEntry): void {
	const entries = readJournal(dataDir).filter((item) => item.id !== entry.id);
	entries.push(entry);
	writeJournal(dataDir, entries);
}

/** The newest entry for this workspace that can still be undone. */
export function latestUndoable(
	dataDir: string,
	cwd: string,
): RestoreJournalEntry | undefined {
	const key = workspaceKey(cwd);
	const entries = readJournal(dataDir).filter(
		(entry) => workspaceKey(entry.cwd) === key,
	);
	const last = entries[entries.length - 1];
	if (!last || last.state === "undone" || last.state === "failed") return undefined;
	// Rogue Agent build 24: a finished undo is the newest entry right after an
	// undo. Offering to "undo" it made the offer come back (measured live in
	// Build 23). An undo that did not finish stays offered, so a crash during
	// the undo can still be put right.
	if (last.mode === "undo" && last.state === "finished") return undefined;
	return last;
}

/**
 * Runs a restore inside the safety net. `work` performs the real restore and
 * returns whatever the caller needs. Files are snapshotted first only when the
 * mode touches them.
 */
export async function withRestoreSafety<T>(
	input: {
		dataDir: string;
		cwd: string;
		sessionId: string;
		checkpointRunCount: number;
		mode: RestoreMode;
	},
	work: () => Promise<T>,
): Promise<{ result: T; entry?: RestoreJournalEntry }> {
	if (input.mode === "chat") return { result: await work() };
	// File checkpoints only exist for git workspaces; outside one there are no
	// files for the restore to touch, so there is nothing to protect.
	if ((await optionalGit(input.cwd, ["rev-parse", "--is-inside-work-tree"])) !== "true") {
		return { result: await work() };
	}
	const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
	const snap = await snapshotWorkspace(
		input.cwd,
		id,
		`Rogue Agent: files before restore to run ${input.checkpointRunCount}`,
	);
	const entry: RestoreJournalEntry = {
		id,
		cwd: input.cwd,
		sessionId: input.sessionId,
		checkpointRunCount: input.checkpointRunCount,
		mode: input.mode,
		snapshot: snap.commit,
		ref: snap.ref,
		headBefore: snap.head,
		startedAt: new Date().toISOString(),
		state: "started",
	};
	upsert(input.dataDir, entry);
	try {
		const result = await work();
		entry.state = "finished";
		entry.finishedAt = new Date().toISOString();
		entry.headAfter = await optionalGit(input.cwd, ["rev-parse", "--verify", "HEAD"]);
		upsert(input.dataDir, entry);
		return { result, entry };
	} catch (error) {
		// The core restore rolls its own changes back on failure, so nothing is
		// left to undo; keep the snapshot ref anyway as a last resort.
		entry.state = "failed";
		entry.error = error instanceof Error ? error.message : String(error);
		upsert(input.dataDir, entry);
		throw error;
	}
}

/**
 * Puts the workspace files back exactly as they were before restore `id`.
 * Takes a snapshot first, so the undo itself can be undone.
 */
export async function undoRestore(
	dataDir: string,
	id: string,
): Promise<RestoreJournalEntry> {
	const entry = readJournal(dataDir).find((item) => item.id === id);
	if (!entry) throw new Error("That restore is no longer in the journal.");
	if (entry.state === "undone") throw new Error("That restore was already undone.");
	const cwd = entry.cwd;
	await git(cwd, ["cat-file", "-e", `${entry.snapshot}^{commit}`]).catch(() => {
		throw new Error(
			"The saved copy of your files from before the restore is missing, so it cannot be undone.",
		);
	});
	const currentHead = await optionalGit(cwd, ["rev-parse", "--verify", "HEAD"]);
	// HEAD may only be where the restore left it (or where it started, if the
	// restore died before moving it). Anything else means new commits were made
	// since; moving HEAD would drop them, so refuse.
	const allowedHeads = new Set(
		[entry.headBefore, entry.headAfter].filter(Boolean) as string[],
	);
	if (currentHead && !allowedHeads.has(currentHead)) {
		throw new Error(
			"New commits were made after this restore. Undo would remove them, so it was not run. Move the branch back first if you really want the old files.",
		);
	}
	const undoId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
	const before = await snapshotWorkspace(
		cwd,
		undoId,
		`Rogue Agent: files before undoing restore ${id}`,
	);
	const undoEntry: RestoreJournalEntry = {
		id: undoId,
		cwd,
		sessionId: entry.sessionId,
		checkpointRunCount: entry.checkpointRunCount,
		mode: "undo",
		snapshot: before.commit,
		ref: before.ref,
		headBefore: before.head,
		startedAt: new Date().toISOString(),
		state: "started",
	};
	upsert(dataDir, undoEntry);
	if (entry.headBefore && currentHead && currentHead !== entry.headBefore) {
		await git(cwd, [
			"update-ref",
			"-m",
			"rogue: undo checkpoint restore",
			"HEAD",
			entry.headBefore,
			currentHead,
		]);
	}
	if (entry.headBefore) await git(cwd, ["reset", "--hard"]);
	await git(cwd, ["clean", "-fd"]);
	await git(cwd, [...RAW_BYTES, "restore", `--source=${entry.snapshot}`, "--worktree", "--", "."]);
	entry.state = "undone";
	upsert(dataDir, entry);
	undoEntry.state = "finished";
	undoEntry.finishedAt = new Date().toISOString();
	undoEntry.headAfter = await optionalGit(cwd, ["rev-parse", "--verify", "HEAD"]);
	upsert(dataDir, undoEntry);
	return entry;
}

// ---- compare ----

export type CompareFile = {
	path: string;
	status: "added" | "deleted" | "modified";
	additions: number;
	deletions: number;
	before?: string;
	after?: string;
	truncated?: boolean;
};

const MAX_COMPARE_FILES = 200;
const MAX_COMPARE_CHARS = 60_000;

function countLineChanges(before: string, after: string) {
	const counts = new Map<string, number>();
	// Rogue Agent build 24: split on CRLF too. Git hands back the checkpoint
	// with LF while the Windows file on disk has CRLF, so every line counted as
	// changed (measured live: one added line showed as +3 -2).
	const beforeLines = before ? before.split(/\r?\n/) : [];
	const afterLines = after ? after.split(/\r?\n/) : [];
	for (const line of beforeLines) counts.set(line, (counts.get(line) ?? 0) + 1);
	let additions = 0;
	for (const line of afterLines) {
		const left = counts.get(line) ?? 0;
		if (left > 0) counts.set(line, left - 1);
		else additions += 1;
	}
	let deletions = 0;
	for (const value of counts.values()) deletions += value;
	return { additions, deletions };
}

/**
 * Turns core's checkpoint-vs-workspace diffs into a compact list. "before" is
 * the checkpoint (what a files restore would bring back); "after" is now.
 */
export function summarizeCompare(
	cwd: string,
	diffs: Array<{ filePath: string; leftContent: string; rightContent: string }>,
	existsNow: (absolutePath: string) => boolean = existsSync,
	existedAtCheckpoint?: (absolutePath: string) => boolean,
): { files: CompareFile[]; total: number } {
	const root = resolve(cwd);
	const files = diffs.slice(0, MAX_COMPARE_FILES).map((diff) => {
		const before = diff.leftContent;
		const after = diff.rightContent;
		const nowExists = existsNow(diff.filePath);
		const thenExists = existedAtCheckpoint
			? existedAtCheckpoint(diff.filePath)
			: before.length > 0;
		const status: CompareFile["status"] = !nowExists
			? "deleted"
			: !thenExists
				? "added"
				: "modified";
		const truncated =
			before.length > MAX_COMPARE_CHARS || after.length > MAX_COMPARE_CHARS;
		const rel = diff.filePath.startsWith(root)
			? diff.filePath.slice(root.length).replace(/^[\\/]+/, "")
			: diff.filePath;
		return {
			path: rel.replace(/\\/g, "/"),
			status,
			...countLineChanges(before, after),
			before: before.slice(0, MAX_COMPARE_CHARS),
			after: after.slice(0, MAX_COMPARE_CHARS),
			...(truncated ? { truncated: true } : {}),
		};
	});
	return { files, total: diffs.length };
}
