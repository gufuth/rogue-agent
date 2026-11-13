import {
	execFile as execFileCallback,
	spawn,
} from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import type { CheckpointEntry } from "../hooks/checkpoint-hooks";
import type { SessionRecord } from "../types/sessions";
import {
	findCheckpointForRun,
	readSessionCheckpointHistory,
} from "./checkpoint-restore";

const execFile = promisify(execFileCallback);
const MAX_GIT_OUTPUT = 50 * 1024 * 1024;

export interface CheckpointContentDiff {
	filePath: string;
	leftContent: string;
	rightContent: string;
	/**
	 * True when this file is known to differ but its contents were not read
	 * (it came after `maxContentFiles`). Both contents are then empty.
	 */
	contentSkipped?: boolean;
}

/** The git calls the compare makes; tests swap this to count them. */
export interface CheckpointGitRunner {
	run(cwd: string, args: string[]): Promise<string>;
	runWithInput(cwd: string, args: string[], input: string): Promise<string>;
}

export interface CheckpointDiffOptions {
	/**
	 * Read file contents only for this many changed files (in path order); the
	 * rest are listed without contents. Default: read all, as before.
	 */
	maxContentFiles?: number;
	git?: CheckpointGitRunner;
}

export interface CheckpointComparePlan {
	checkpoint: CheckpointEntry;
	cwd: string;
}

export interface CheckpointWorkspaceCompareResult
	extends CheckpointComparePlan {
	diffs: CheckpointContentDiff[];
}

async function runGit(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFile("git", ["-C", cwd, ...args], {
		windowsHide: true,
		maxBuffer: MAX_GIT_OUTPUT,
		encoding: "utf8",
	});
	return stdout;
}

/** Runs git with `input` on stdin; used for the batch commands. */
function runGitWithInput(
	cwd: string,
	args: string[],
	input: string,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn("git", ["-C", cwd, ...args], {
			windowsHide: true,
			stdio: ["pipe", "pipe", "pipe"],
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let size = 0;
		child.stdout.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_GIT_OUTPUT) {
				child.kill();
				reject(new Error("git output too large"));
				return;
			}
			out.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
			else
				reject(
					new Error(
						`git ${args[0]} failed (${code}): ${Buffer.concat(err).toString("utf8").slice(0, 200)}`,
					),
				);
		});
		// A closed stdin (git exited early) must not crash the process.
		child.stdin.on("error", () => {});
		child.stdin.end(input);
	});
}

export const realCheckpointGitRunner: CheckpointGitRunner = {
	run: runGit,
	runWithInput: runGitWithInput,
};

function parseNulList(output: string): string[] {
	return output.split("\0").filter(Boolean);
}

function resolveGitPath(cwd: string, relativePath: string): string {
	const absolutePath = path.resolve(cwd, relativePath);
	const relativeFromCwd = path.relative(cwd, absolutePath);
	if (relativeFromCwd.startsWith("..") || path.isAbsolute(relativeFromCwd)) {
		throw new Error(`Checkpoint diff path escapes workspace: ${relativePath}`);
	}
	return absolutePath;
}

async function readCheckpointFile(
	git: CheckpointGitRunner,
	cwd: string,
	ref: string,
	relativePath: string,
): Promise<string> {
	try {
		return await git.run(cwd, ["show", `${ref}:${relativePath}`]);
	} catch {
		// Stash-shaped checkpoints keep files that were untracked at snapshot
		// time in a third-parent commit (see createWorktreeStashCommit), not in
		// the stash commit's own tree. Fall back to it so pre-existing
		// untracked files don't falsely appear as newly added.
		try {
			return await git.run(cwd, ["show", `${ref}^3:${relativePath}`]);
		} catch {
			return "";
		}
	}
}

async function readWorktreeFile(
	cwd: string,
	relativePath: string,
): Promise<string> {
	try {
		return await fs.readFile(resolveGitPath(cwd, relativePath), "utf8");
	} catch {
		return "";
	}
}

async function listCheckpointUntrackedPaths(
	git: CheckpointGitRunner,
	cwd: string,
	ref: string,
): Promise<string[]> {
	// Untracked-at-snapshot files live in the stash commit's third parent.
	// Plain commit checkpoints (and stashes without untracked files) have no
	// third parent, so treat failure as "none".
	try {
		return parseNulList(
			await git.run(cwd, ["ls-tree", "-r", "-z", "--name-only", `${ref}^3`]),
		);
	} catch {
		return [];
	}
}

/**
 * Of the files git does not report as changed (new files, and files that were
 * untracked when the checkpoint was taken), keep the ones that really differ
 * from the checkpoint. Two batch git commands plus one stat per file replace a
 * `git show` and a disk read per file: a 6000-file turn took minutes before.
 */
async function keepChangedCandidates(
	git: CheckpointGitRunner,
	cwd: string,
	ref: string,
	candidates: string[],
): Promise<string[]> {
	// stdin-based batches are one path per line, so a path with a line break
	// cannot be checked this way; call it changed (it is shown, not hidden).
	const batchable = candidates.filter((p) => !/[\r\n]/.test(p));
	const odd = candidates.filter((p) => /[\r\n]/.test(p));
	if (batchable.length === 0) return odd;

	const worktree = await mapWithLimit(batchable, 64, async (relativePath) => {
		try {
			const stat = await fs.lstat(resolveGitPath(cwd, relativePath));
			return { size: stat.isFile() ? stat.size : -1 };
		} catch {
			return null;
		}
	});

	type Blob = { sha: string; size: number } | null;
	const parseBatch = (output: string): Blob[] =>
		output.split("\n").map((line) => {
			const m = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(line.trim());
			return m ? { sha: m[1] as string, size: Number(m[2]) } : null;
		});
	const checkpoint = parseBatch(
		await git.runWithInput(
			cwd,
			["cat-file", "--batch-check"],
			`${batchable.map((p) => `${ref}:${p}`).join("\n")}\n`,
		),
	);
	const missing = batchable
		.map((p, i) => ({ p, i }))
		.filter(({ i }) => !checkpoint[i]);
	if (missing.length > 0) {
		// Untracked-at-snapshot files live in the third parent of a stash commit.
		const fromThirdParent = parseBatch(
			await git.runWithInput(
				cwd,
				["cat-file", "--batch-check"],
				`${missing.map(({ p }) => `${ref}^3:${p}`).join("\n")}\n`,
			),
		);
		missing.forEach(({ i }, k) => {
			checkpoint[i] = fromThirdParent[k] ?? null;
		});
	}

	// Hash the files that exist now, exactly as git would store them.
	const toHash = batchable.filter((_, i) => (worktree[i]?.size ?? -1) >= 0);
	const hashed = new Map<string, string>();
	if (toHash.length > 0) {
		const lines = (
			await git.runWithInput(
				cwd,
				["hash-object", "--stdin-paths"],
				`${toHash.join("\n")}\n`,
			)
		)
			.split("\n")
			.filter(Boolean);
		toHash.forEach((p, k) => {
			if (lines[k]) hashed.set(p, lines[k] as string);
		});
	}

	const changed: string[] = [...odd];
	batchable.forEach((relativePath, i) => {
		const now = worktree[i];
		const then = checkpoint[i];
		if (!now) {
			// Gone now: a change unless it was an empty file back then.
			if (!then || then.size === 0) return;
			changed.push(relativePath);
			return;
		}
		if (now.size === 0 && !then) return; // empty new file reads as "" on both sides
		if (then && now.size >= 0 && hashed.get(relativePath) === then.sha) return;
		changed.push(relativePath);
	});
	return changed;
}

async function listChangedPaths(
	git: CheckpointGitRunner,
	cwd: string,
	checkpoint: CheckpointEntry,
): Promise<string[]> {
	await git.run(cwd, ["cat-file", "-e", `${checkpoint.ref}^{tree}`]);
	const [trackedOutput, untrackedOutput, checkpointUntracked] =
		await Promise.all([
			git.run(cwd, ["diff", "--name-only", "-z", checkpoint.ref, "--"]),
			git.run(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
			listCheckpointUntrackedPaths(git, cwd, checkpoint.ref),
		]);
	// git already says these differ from the checkpoint.
	const tracked = new Set(parseNulList(trackedOutput));
	// Everything else is checked by hash; unchanged ones drop out.
	const candidates = new Set([
		...parseNulList(untrackedOutput),
		// Include files untracked at snapshot time so ones deleted since then
		// still show up; unchanged ones are filtered out by comparing hashes.
		...checkpointUntracked,
	]);
	for (const p of tracked) candidates.delete(p);
	const changedCandidates = await keepChangedCandidates(git, cwd, checkpoint.ref, [
		...candidates,
	]);
	return [...new Set([...tracked, ...changedCandidates])].sort((a, b) =>
		a.localeCompare(b),
	);
}

export function createCheckpointComparePlan(input: {
	session: SessionRecord;
	checkpointRunCount: number;
	cwd?: string;
}): CheckpointComparePlan {
	const runCount = input.checkpointRunCount;
	if (!Number.isInteger(runCount) || runCount < 1) {
		throw new Error("checkpointRunCount must be a positive integer");
	}
	const checkpoint = findCheckpointForRun(
		readSessionCheckpointHistory(input.session),
		runCount,
	);
	if (!checkpoint) {
		throw new Error(
			`No checkpoint found at or before run ${runCount} in session ${input.session.sessionId}`,
		);
	}
	const cwd = (
		input.cwd?.trim() ||
		input.session.cwd ||
		input.session.workspaceRoot
	).trim();
	if (!cwd) {
		throw new Error("cwd or workspaceRoot is required to compare a checkpoint");
	}
	return { checkpoint, cwd };
}

/** Files read at once. A 6000-file turn used to start thousands of git processes together. */
const MAX_PARALLEL_FILES = 16;

/** Like `Promise.all(items.map(fn))` but runs at most `limit` at a time; keeps the order. */
export async function mapWithLimit<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < items.length) {
			const index = next++;
			results[index] = await fn(items[index] as T, index);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker),
	);
	return results;
}

export async function buildCheckpointWorkspaceDiff(
	cwd: string,
	checkpoint: CheckpointEntry,
	options: CheckpointDiffOptions = {},
): Promise<CheckpointContentDiff[]> {
	const git = options.git ?? realCheckpointGitRunner;
	const changedPaths = await listChangedPaths(git, cwd, checkpoint);
	const limit =
		options.maxContentFiles === undefined
			? changedPaths.length
			: Math.max(0, Math.floor(options.maxContentFiles));
	const shown = changedPaths.slice(0, limit);
	const rest = changedPaths.slice(limit);
	const read = await mapWithLimit(
		shown,
		MAX_PARALLEL_FILES,
		async (relativePath): Promise<CheckpointContentDiff> => {
			const [leftContent, rightContent] = await Promise.all([
				readCheckpointFile(git, cwd, checkpoint.ref, relativePath),
				readWorktreeFile(cwd, relativePath),
			]);
			return {
				filePath: resolveGitPath(cwd, relativePath),
				leftContent,
				rightContent,
			};
		},
	);
	const skipped: CheckpointContentDiff[] = rest.map((relativePath) => ({
		filePath: resolveGitPath(cwd, relativePath),
		leftContent: "",
		rightContent: "",
		contentSkipped: true,
	}));
	return [
		...read.filter((diff) => diff.leftContent !== diff.rightContent),
		...skipped,
	];
}

export async function compareCheckpointToWorkspace(input: {
	session: SessionRecord;
	checkpointRunCount: number;
	cwd?: string;
	/** Read file contents for only this many changed files; see CheckpointDiffOptions. */
	maxContentFiles?: number;
}): Promise<CheckpointWorkspaceCompareResult> {
	const plan = createCheckpointComparePlan(input);
	const diffs = await buildCheckpointWorkspaceDiff(plan.cwd, plan.checkpoint, {
		maxContentFiles: input.maxContentFiles,
	});
	return { ...plan, diffs };
}
