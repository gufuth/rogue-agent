/**
 * Per-session file-change journal (Rogue Agent recovery).
 *
 * Every file the agent's edit tools change gets an `intent` record, flushed to
 * disk BEFORE the file is touched. The record carries the before/after content
 * hashes, and the prior bytes are stored as a content-addressed blob, so the
 * change can be undone in any folder, Git or not. After the write an `applied`
 * (or `failed`) record closes it. An intent with no closing record means the
 * process died mid-operation: the change is reported as `uncertain`, never
 * silently assumed done.
 *
 * Layout under the app data dir (CLINE_DIR):
 *   <root>/<session>/journal.jsonl   append-only, one JSON record per line
 *   <root>/<session>/blobs/<sha256>  prior/new file contents
 *
 * Undo rules:
 * - A change is undone only if the file still holds exactly the agent's
 *   result (hash match). Otherwise it is a conflict: nothing is written unless
 *   the caller forces it, and a forced undo first snapshots the user's content
 *   so it can be recovered from the blob store.
 * - A change with a later, still-active agent change to the same file cannot
 *   be undone on its own: undo the later change first (or "undo all").
 * - "Undo all" walks newest to oldest and checks the whole chain before
 *   writing anything; any conflict aborts it with nothing changed.
 * - Undo writes are journaled too and use the same atomic writer.
 */
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import { resolveClineDataDir } from "@cline/shared/storage";
import { type AtomicWriteFs, atomicWriteFile } from "./atomic-write";

export type FileChangeOp = "create" | "modify" | "delete";
export type FileChangeStatus = "applied" | "failed" | "uncertain" | "reverted";
/** What the file on disk holds now, relative to the change. */
export type FileChangeDiskState =
	| "matches_after"
	| "matches_before"
	| "modified"
	| "unreadable";

/** Prior content above this size is not snapshotted; such a change cannot be undone. */
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

type IntentRecord = {
	type: "intent";
	v: 1;
	id: string;
	sessionId: string;
	toolCallId?: string;
	tool: string;
	groupId?: string;
	path: string;
	op: FileChangeOp;
	beforeHash: string | null;
	afterHash: string | null;
	beforeSize: number;
	afterSize: number;
	beforeStored: boolean;
	afterStored: boolean;
	at: string;
};
type JournalRecord =
	| IntentRecord
	| { type: "applied"; id: string; at: string }
	| { type: "failed"; id: string; at: string; error: string }
	| {
			type: "revert_intent";
			id: string;
			revertId: string;
			at: string;
			forced: boolean;
			overwrittenHash: string | null;
	  }
	| { type: "reverted"; id: string; revertId: string; at: string }
	| {
			type: "revert_failed";
			id: string;
			revertId: string;
			at: string;
			error: string;
	  };

export interface FileChange {
	id: string;
	seq: number;
	sessionId: string;
	toolCallId?: string;
	tool: string;
	groupId?: string;
	path: string;
	op: FileChangeOp;
	beforeHash: string | null;
	afterHash: string | null;
	beforeSize: number;
	afterSize: number;
	/** False when the prior content was too large to snapshot: cannot be undone. */
	undoable: boolean;
	afterStored: boolean;
	at: string;
	status: FileChangeStatus;
	/** Set when status is `uncertain`: which step was interrupted. */
	uncertainStep?: "apply" | "revert";
	error?: string;
	revertedAt?: string;
	/** Hash of user content a forced undo overwrote (recoverable blob). */
	overwrittenHash?: string | null;
}

export interface FileChangeView extends FileChange {
	diskState: FileChangeDiskState;
	/** An active agent change to the same file that is newer than this one. */
	laterChangeId?: string;
}

export type RevertResult =
	| { result: "reverted"; changeId: string; forced: boolean; noop?: boolean }
	| { result: "already_reverted"; changeId: string }
	| { result: "nothing_to_undo"; changeId: string }
	| { result: "not_undoable"; changeId: string; reason: "snapshot_too_large" }
	| { result: "blocked"; changeId: string; laterChangeId: string }
	| {
			result: "conflict";
			changeId: string;
			path: string;
			diskState: FileChangeDiskState;
	  }
	| { result: "failed"; changeId: string; error: string }
	| { result: "not_found"; changeId: string };

export interface RevertAllResult {
	result: "done" | "conflict";
	reverted: string[];
	conflicts: Array<{
		changeId: string;
		path: string;
		diskState: FileChangeDiskState;
	}>;
	skipped: Array<{ path: string; reason: "snapshot_too_large" }>;
	failed: Array<{ changeId: string; error: string }>;
}

const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export function sessionJournalKey(sessionId: string): string {
	return SAFE_SESSION_ID.test(sessionId) && !sessionId.includes("..")
		? sessionId
		: `h-${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}`;
}

/**
 * Identity of a file for ordering and grouping. Windows paths are compared
 * case-insensitively (models send `c:\` and `C:\` interchangeably); the
 * recorded path is kept as is for display and writes.
 */
export function filePathKey(
	filePath: string,
	platform: NodeJS.Platform = process.platform,
): string {
	const resolved = path.resolve(filePath);
	return platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function hashBytes(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function errorCode(error: unknown): string | undefined {
	return error && typeof error === "object" && "code" in error
		? String((error as { code?: unknown }).code)
		: undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Read a file's bytes, or null when it does not exist. */
export async function readBytesOrNull(
	filePath: string,
): Promise<Buffer | null> {
	try {
		return await nodeFs.readFile(filePath);
	} catch (error) {
		if (errorCode(error) === "ENOENT") return null;
		throw error;
	}
}

export interface FileChangeJournalOptions {
	/** Filesystem used for the agent-side writes (undo). Injectable for tests. */
	fs?: AtomicWriteFs;
	now?: () => Date;
}

export interface BeginChangeInput {
	sessionId: string;
	toolCallId?: string;
	tool: string;
	groupId?: string;
	path: string;
	before: Uint8Array | null;
	after: Uint8Array | null;
}

export class FileChangeJournal {
	readonly root: string;
	private readonly fs?: AtomicWriteFs;
	private readonly now: () => Date;
	private readonly queues = new Map<string, Promise<unknown>>();

	constructor(root: string, options: FileChangeJournalOptions = {}) {
		this.root = root;
		this.fs = options.fs;
		this.now = options.now ?? (() => new Date());
	}

	sessionDir(sessionId: string): string {
		return path.join(this.root, sessionJournalKey(sessionId));
	}

	private journalPath(sessionId: string): string {
		return path.join(this.sessionDir(sessionId), "journal.jsonl");
	}

	private blobPath(sessionId: string, hash: string): string {
		if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("invalid blob hash");
		return path.join(this.sessionDir(sessionId), "blobs", hash);
	}

	/** Serialize journal mutations per session inside this process. */
	private serialize<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
		const key = sessionJournalKey(sessionId);
		const previous = this.queues.get(key) ?? Promise.resolve();
		const next = previous.then(task, task);
		this.queues.set(
			key,
			next.catch(() => undefined),
		);
		return next;
	}

	private async append(sessionId: string, record: JournalRecord): Promise<void> {
		const file = this.journalPath(sessionId);
		await nodeFs.mkdir(path.dirname(file), { recursive: true });
		const handle = await nodeFs.open(file, "a");
		try {
			await handle.write(`${JSON.stringify(record)}\n`);
			await handle.sync();
		} finally {
			await handle.close();
		}
	}

	private async storeBlob(sessionId: string, bytes: Uint8Array): Promise<string> {
		const hash = hashBytes(bytes);
		const file = this.blobPath(sessionId, hash);
		try {
			await nodeFs.access(file);
			return hash;
		} catch {
			await atomicWriteFile(file, bytes, { mkdirp: true });
			return hash;
		}
	}

	async readBlob(sessionId: string, hash: string | null): Promise<Buffer | null> {
		if (!hash) return null;
		try {
			return await nodeFs.readFile(this.blobPath(sessionId, hash));
		} catch (error) {
			if (errorCode(error) === "ENOENT") return null;
			throw error;
		}
	}

	private newId(): string {
		return `${this.now().getTime().toString(36)}-${randomBytes(5).toString("hex")}`;
	}

	/**
	 * Record a change before it is applied. Resolves only after the intent and
	 * the prior-content snapshot are on disk. Throws if they cannot be written,
	 * in which case the caller must not apply the change.
	 */
	begin(input: BeginChangeInput): Promise<string> {
		return this.serialize(input.sessionId, async () => {
			const op: FileChangeOp =
				input.after === null
					? "delete"
					: input.before === null
						? "create"
						: "modify";
			const beforeHash = input.before ? hashBytes(input.before) : null;
			const afterHash = input.after ? hashBytes(input.after) : null;
			let beforeStored = input.before === null;
			if (input.before && input.before.byteLength <= MAX_SNAPSHOT_BYTES) {
				await this.storeBlob(input.sessionId, input.before);
				beforeStored = true;
			}
			let afterStored = input.after === null;
			if (input.after && input.after.byteLength <= MAX_SNAPSHOT_BYTES) {
				await this.storeBlob(input.sessionId, input.after);
				afterStored = true;
			}
			const id = this.newId();
			await this.append(input.sessionId, {
				type: "intent",
				v: 1,
				id,
				sessionId: input.sessionId,
				...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
				tool: input.tool,
				...(input.groupId ? { groupId: input.groupId } : {}),
				path: path.resolve(input.path),
				op,
				beforeHash,
				afterHash,
				beforeSize: input.before?.byteLength ?? 0,
				afterSize: input.after?.byteLength ?? 0,
				beforeStored,
				afterStored,
				at: this.now().toISOString(),
			});
			return id;
		});
	}

	complete(sessionId: string, id: string): Promise<void> {
		return this.serialize(sessionId, () =>
			this.append(sessionId, {
				type: "applied",
				id,
				at: this.now().toISOString(),
			}),
		);
	}

	fail(sessionId: string, id: string, error: unknown): Promise<void> {
		return this.serialize(sessionId, () =>
			this.append(sessionId, {
				type: "failed",
				id,
				at: this.now().toISOString(),
				error: errorMessage(error).slice(0, 500),
			}),
		);
	}

	private async readRecords(sessionId: string): Promise<JournalRecord[]> {
		let text: string;
		try {
			text = await nodeFs.readFile(this.journalPath(sessionId), "utf8");
		} catch (error) {
			if (errorCode(error) === "ENOENT") return [];
			throw error;
		}
		const records: JournalRecord[] = [];
		for (const line of text.split("\n")) {
			if (!line.trim()) continue;
			try {
				const parsed = JSON.parse(line) as JournalRecord;
				if (parsed && typeof parsed === "object" && "type" in parsed) {
					records.push(parsed);
				}
			} catch {
				// A torn last line from a crash is skipped, not fatal.
			}
		}
		return records;
	}

	/** All changes of a session, oldest first, with their reconciled status. */
	async list(sessionId: string): Promise<FileChange[]> {
		const records = await this.readRecords(sessionId);
		const byId = new Map<string, FileChange>();
		const order: FileChange[] = [];
		const pendingRevert = new Map<string, string>();
		// Status before an undo attempt, so a failed undo restores it exactly
		// (an unconfirmed apply must stay unconfirmed).
		const beforeRevert = new Map<
			string,
			Pick<FileChange, "status" | "uncertainStep">
		>();
		for (const record of records) {
			if (record.type === "intent") {
				if (byId.has(record.id)) continue;
				const change: FileChange = {
					id: record.id,
					seq: order.length,
					sessionId: record.sessionId,
					...(record.toolCallId ? { toolCallId: record.toolCallId } : {}),
					tool: record.tool,
					...(record.groupId ? { groupId: record.groupId } : {}),
					path: record.path,
					op: record.op,
					beforeHash: record.beforeHash,
					afterHash: record.afterHash,
					beforeSize: record.beforeSize,
					afterSize: record.afterSize,
					undoable: record.beforeStored,
					afterStored: record.afterStored,
					at: record.at,
					status: "uncertain",
					uncertainStep: "apply",
				};
				byId.set(record.id, change);
				order.push(change);
				continue;
			}
			const change = byId.get(record.id);
			if (!change) continue;
			switch (record.type) {
				case "applied":
					change.status = "applied";
					delete change.uncertainStep;
					break;
				case "failed":
					change.status = "failed";
					change.error = record.error;
					delete change.uncertainStep;
					break;
				case "revert_intent":
					pendingRevert.set(record.id, record.revertId);
					if (change.uncertainStep !== "revert") {
						beforeRevert.set(record.id, {
							status: change.status,
							uncertainStep: change.uncertainStep,
						});
					}
					change.status = "uncertain";
					change.uncertainStep = "revert";
					change.overwrittenHash = record.overwrittenHash;
					break;
				case "reverted":
					if (pendingRevert.get(record.id) === record.revertId) {
						pendingRevert.delete(record.id);
					}
					change.status = "reverted";
					change.revertedAt = record.at;
					delete change.uncertainStep;
					break;
				case "revert_failed": {
					pendingRevert.delete(record.id);
					// The atomic writer leaves the file untouched on failure, so the
					// change is back to its pre-undo state.
					const prior = beforeRevert.get(record.id);
					change.status = prior?.status ?? "applied";
					if (prior?.uncertainStep) {
						change.uncertainStep = prior.uncertainStep;
					} else {
						delete change.uncertainStep;
					}
					change.error = record.error;
					break;
				}
			}
		}
		return order;
	}

	private async diskHash(filePath: string): Promise<string | null | undefined> {
		try {
			const bytes = await readBytesOrNull(filePath);
			return bytes ? hashBytes(bytes) : null;
		} catch {
			return undefined; // unreadable (directory, permissions, lock)
		}
	}

	private classify(
		change: FileChange,
		current: string | null | undefined,
	): FileChangeDiskState {
		if (current === undefined) return "unreadable";
		if (current === change.afterHash) return "matches_after";
		if (current === change.beforeHash) return "matches_before";
		return "modified";
	}

	private static isActive(change: FileChange): boolean {
		return change.status === "applied" || change.status === "uncertain";
	}

	/** List with the live disk state of each change (for the Changes panel). */
	async inspect(sessionId: string): Promise<FileChangeView[]> {
		const changes = await this.list(sessionId);
		const hashes = new Map<string, string | null | undefined>();
		const views: FileChangeView[] = [];
		for (const change of changes) {
			const key = filePathKey(change.path);
			if (!hashes.has(key)) {
				hashes.set(key, await this.diskHash(change.path));
			}
			const later = changes.find(
				(other) =>
					other.seq > change.seq &&
					filePathKey(other.path) === filePathKey(change.path) &&
					FileChangeJournal.isActive(other),
			);
			views.push({
				...change,
				diskState: this.classify(change, hashes.get(key)),
				...(later ? { laterChangeId: later.id } : {}),
			});
		}
		return views;
	}

	/** Undo one change. See the module comment for the rules. */
	revert(
		sessionId: string,
		changeId: string,
		options: { force?: boolean } = {},
	): Promise<RevertResult> {
		return this.serialize(sessionId, async () => {
			const changes = await this.list(sessionId);
			const change = changes.find((c) => c.id === changeId);
			if (!change) return { result: "not_found", changeId };
			const later = changes.find(
				(other) =>
					other.seq > change.seq &&
					filePathKey(other.path) === filePathKey(change.path) &&
					FileChangeJournal.isActive(other),
			);
			if (later && FileChangeJournal.isActive(change)) {
				return { result: "blocked", changeId, laterChangeId: later.id };
			}
			return this.revertUnlocked(change, options.force === true);
		});
	}

	private async revertUnlocked(
		change: FileChange,
		force: boolean,
	): Promise<RevertResult> {
		const changeId = change.id;
		if (change.status === "reverted") {
			return { result: "already_reverted", changeId };
		}
		if (change.status === "failed") {
			return { result: "nothing_to_undo", changeId };
		}
		if (!change.undoable) {
			return { result: "not_undoable", changeId, reason: "snapshot_too_large" };
		}
		const current = await this.diskHash(change.path);
		const diskState = this.classify(change, current);
		const revertId = this.newId();
		const sessionId = change.sessionId;
		if (diskState === "matches_before" && change.status === "uncertain") {
			// The interrupted step never changed the file (or an interrupted undo
			// already finished it): record the outcome, write nothing.
			await this.append(sessionId, {
				type: "revert_intent",
				id: changeId,
				revertId,
				at: this.now().toISOString(),
				forced: false,
				overwrittenHash: null,
			});
			await this.append(sessionId, {
				type: "reverted",
				id: changeId,
				revertId,
				at: this.now().toISOString(),
			});
			return { result: "reverted", changeId, forced: false, noop: true };
		}
		if (diskState !== "matches_after") {
			if (!force || diskState === "unreadable") {
				return { result: "conflict", changeId, path: change.path, diskState };
			}
		}
		let overwrittenHash: string | null = null;
		if (diskState !== "matches_after") {
			// Forced: keep the user's current content recoverable first.
			const currentBytes = await readBytesOrNull(change.path);
			overwrittenHash = currentBytes
				? await this.storeBlob(sessionId, currentBytes)
				: null;
		}
		await this.append(sessionId, {
			type: "revert_intent",
			id: changeId,
			revertId,
			at: this.now().toISOString(),
			forced: diskState !== "matches_after",
			overwrittenHash,
		});
		try {
			if (change.beforeHash === null) {
				await (this.fs ?? nodeFs).unlink(change.path).catch((error) => {
					if (errorCode(error) !== "ENOENT") throw error;
				});
			} else {
				const before = await this.readBlob(sessionId, change.beforeHash);
				if (!before) throw new Error("prior-content snapshot is missing");
				await atomicWriteFile(change.path, before, {
					mkdirp: true,
					...(this.fs ? { fs: this.fs } : {}),
				});
			}
		} catch (error) {
			await this.append(sessionId, {
				type: "revert_failed",
				id: changeId,
				revertId,
				at: this.now().toISOString(),
				error: errorMessage(error).slice(0, 500),
			});
			return { result: "failed", changeId, error: errorMessage(error) };
		}
		await this.append(sessionId, {
			type: "reverted",
			id: changeId,
			revertId,
			at: this.now().toISOString(),
		});
		return {
			result: "reverted",
			changeId,
			forced: diskState !== "matches_after",
		};
	}

	/**
	 * Undo every active change of the session, newest first. The whole chain is
	 * checked before anything is written; without `force` any conflict aborts.
	 * Files with a change that cannot be undone (no snapshot) are skipped
	 * entirely so their history is never half-restored.
	 */
	revertAll(
		sessionId: string,
		options: { force?: boolean } = {},
	): Promise<RevertAllResult> {
		return this.serialize(sessionId, async () => {
			const force = options.force === true;
			const changes = await this.list(sessionId);
			const active = changes
				.filter(FileChangeJournal.isActive)
				.sort((a, b) => b.seq - a.seq);
			const out: RevertAllResult = {
				result: "done",
				reverted: [],
				conflicts: [],
				skipped: [],
				failed: [],
			};
			const byPath = new Map<string, FileChange[]>();
			for (const change of active) {
				const key = filePathKey(change.path);
				const list = byPath.get(key) ?? [];
				list.push(change);
				byPath.set(key, list);
			}
			const skippedPaths = new Set<string>();
			for (const [key, list] of byPath) {
				const filePath = list[0]?.path ?? key;
				if (list.some((c) => !c.undoable)) {
					skippedPaths.add(key);
					out.skipped.push({ path: filePath, reason: "snapshot_too_large" });
					continue;
				}
				// Simulate the chain: each undo must find the agent's result.
				let expected = await this.diskHash(filePath);
				for (const change of list) {
					const state = this.classify(change, expected);
					const ok =
						state === "matches_after" ||
						(state === "matches_before" && change.status === "uncertain");
					if (!ok) {
						out.conflicts.push({
							changeId: change.id,
							path: filePath,
							diskState: state,
						});
						if (state === "unreadable") skippedPaths.add(key);
					}
					expected = change.beforeHash;
				}
			}
			if (out.conflicts.length > 0 && !force) {
				out.result = "conflict";
				return out;
			}
			for (const change of active) {
				const key = filePathKey(change.path);
				if (skippedPaths.has(key)) continue;
				const result = await this.revertUnlocked(change, force);
				if (result.result === "reverted") {
					out.reverted.push(change.id);
				} else if (result.result === "failed") {
					out.failed.push({ changeId: change.id, error: result.error });
					skippedPaths.add(key);
				} else if (result.result === "conflict") {
					out.conflicts.push({
						changeId: change.id,
						path: change.path,
						diskState: result.diskState,
					});
					skippedPaths.add(key);
				}
			}
			if (out.conflicts.length > 0 && out.reverted.length === 0) {
				out.result = "conflict";
			}
			return out;
		});
	}
}

/**
 * Where journals live: `<CLINE data dir>/file-changes`. Active only when the
 * host pins the data dir (the Rogue Agent app always sets CLINE_DIR), so stray
 * library users and unit tests do not write into a home-directory default.
 * `ROGUE_FILE_JOURNAL=0` turns it off; `ROGUE_FILE_JOURNAL_DIR` overrides the
 * location.
 */
export function resolveFileJournalRoot(
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	const explicit = env.ROGUE_FILE_JOURNAL_DIR?.trim();
	if (explicit) return explicit;
	if (env.ROGUE_FILE_JOURNAL?.trim() === "0") return undefined;
	if (!env.CLINE_DIR?.trim() && !env.CLINE_DATA_DIR?.trim()) return undefined;
	return path.join(resolveClineDataDir(), "file-changes");
}

const journals = new Map<string, FileChangeJournal>();

export function getDefaultFileJournal(): FileChangeJournal | undefined {
	const root = resolveFileJournalRoot();
	if (!root) return undefined;
	let journal = journals.get(root);
	if (!journal) {
		journal = new FileChangeJournal(root);
		journals.set(root, journal);
	}
	return journal;
}
