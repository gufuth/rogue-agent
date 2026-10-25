/**
 * Webview side of the per-edit Changes panel (Rogue Agent recovery). Mirrors
 * the shapes returned by sidecar/file-changes.ts; the journal itself is in
 * @cline/core services/file-journal.
 */
import { desktopClient } from "@/lib/desktop-client";

export type FileChangeStatus = "applied" | "failed" | "uncertain" | "reverted";
export type FileChangeDiskState =
	| "matches_after"
	| "matches_before"
	| "modified"
	| "unreadable";

export type FileChangeView = {
	id: string;
	seq: number;
	sessionId: string;
	toolCallId?: string;
	tool: string;
	groupId?: string;
	path: string;
	op: "create" | "modify" | "delete";
	beforeSize: number;
	afterSize: number;
	undoable: boolean;
	at: string;
	status: FileChangeStatus;
	uncertainStep?: "apply" | "revert";
	error?: string;
	revertedAt?: string;
	diskState: FileChangeDiskState;
	laterChangeId?: string;
};

export type FileChangeContent = {
	result: "ok" | "not_found" | "unavailable";
	path?: string;
	before?: string | null;
	after?: string | null;
	binary?: boolean;
	truncated?: boolean;
	beforeAvailable?: boolean;
	afterAvailable?: boolean;
};

export type RevertResult = {
	result:
		| "reverted"
		| "already_reverted"
		| "nothing_to_undo"
		| "not_undoable"
		| "blocked"
		| "conflict"
		| "failed"
		| "not_found"
		| "unavailable";
	changeId?: string;
	forced?: boolean;
	noop?: boolean;
	error?: string;
	diskState?: FileChangeDiskState;
	laterChangeId?: string;
};

export type RevertAllResult = {
	result: "done" | "conflict" | "unavailable";
	reverted?: string[];
	conflicts?: Array<{ changeId: string; path: string; diskState: string }>;
	skipped?: Array<{ path: string; reason: string }>;
	failed?: Array<{ changeId: string; error: string }>;
};

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const defaultInvoke: Invoke = (command, args) =>
	desktopClient.invoke(command, args);

export function createFileChangesClient(invoke: Invoke = defaultInvoke) {
	return {
		list: (sessionId: string) =>
			invoke<{ enabled: boolean; changes: FileChangeView[] }>(
				"file_changes_list",
				{ sessionId },
			),
		content: (sessionId: string, changeId: string) =>
			invoke<FileChangeContent>("file_change_content", { sessionId, changeId }),
		revert: (sessionId: string, changeId: string, force = false) =>
			invoke<RevertResult>("file_change_revert", {
				sessionId,
				changeId,
				force,
			}),
		revertAll: (sessionId: string, force = false) =>
			invoke<RevertAllResult>("file_changes_revert_all", { sessionId, force }),
	};
}

export function isActiveChange(change: FileChangeView): boolean {
	return change.status === "applied" || change.status === "uncertain";
}

export function opLabel(op: FileChangeView["op"]): string {
	return op === "create" ? "Created" : op === "delete" ? "Deleted" : "Edited";
}

export function statusLabel(change: FileChangeView): string {
	switch (change.status) {
		case "applied":
			return "Applied";
		case "reverted":
			return "Undone";
		case "failed":
			return "Failed, file not changed";
		case "uncertain":
			return change.uncertainStep === "revert"
				? "Undo interrupted"
				: "Interrupted, not confirmed";
	}
}

/**
 * The one warning line shown on a change, or null. Says what is true on disk
 * right now, in plain words.
 */
export function changeWarning(change: FileChangeView): string | null {
	if (!isActiveChange(change)) return null;
	if (!change.undoable) {
		return "The earlier version was too large to save, so this change cannot be undone here.";
	}
	if (change.diskState === "unreadable") {
		return "The file cannot be read right now (locked or missing permissions).";
	}
	if (change.status === "uncertain") {
		if (change.diskState === "matches_before") {
			return change.uncertainStep === "revert"
				? "The app stopped during an undo. The file already holds the earlier version."
				: "The app stopped before this change was confirmed. The file still holds the earlier version.";
		}
		if (change.diskState === "matches_after") {
			return change.uncertainStep === "revert"
				? "The app stopped during an undo. The file still holds the agent's version."
				: "The app stopped before this change was confirmed. The file holds the agent's version.";
		}
		return "The app stopped mid-change and the file now matches neither version.";
	}
	if (change.laterChangeId) {
		return "A later agent change edited this file. Undo that one first.";
	}
	if (change.diskState !== "matches_after") {
		return "This file changed after the agent's edit. Undoing would replace those newer edits.";
	}
	return null;
}

export function needsForceToUndo(change: FileChangeView): boolean {
	return (
		isActiveChange(change) &&
		!change.laterChangeId &&
		change.diskState === "modified"
	);
}

export function canUndo(change: FileChangeView): boolean {
	return (
		isActiveChange(change) &&
		change.undoable &&
		!change.laterChangeId &&
		change.diskState !== "unreadable"
	);
}

export function describeRevert(result: RevertResult): {
	ok: boolean;
	message: string;
} {
	switch (result.result) {
		case "reverted":
			return {
				ok: true,
				message: result.noop
					? "Nothing to write: the file already held the earlier version."
					: result.forced
						? "Undone. Your newer text was saved in the app's recovery folder."
						: "Change undone.",
			};
		case "already_reverted":
			return { ok: true, message: "Already undone." };
		case "nothing_to_undo":
			return { ok: true, message: "That change failed, so there is nothing to undo." };
		case "not_undoable":
			return { ok: false, message: "This change cannot be undone: no saved copy." };
		case "blocked":
			return { ok: false, message: "Undo the later change to this file first." };
		case "conflict":
			return {
				ok: false,
				message: "The file changed after the agent's edit.",
			};
		case "failed":
			return {
				ok: false,
				message: `Undo failed, file left as it was: ${result.error ?? "unknown error"}`,
			};
		case "not_found":
			return { ok: false, message: "That change is no longer in the journal." };
		case "unavailable":
			return { ok: false, message: "Change tracking is not available." };
	}
}

export function describeRevertAll(result: RevertAllResult): {
	ok: boolean;
	message: string;
} {
	if (result.result === "unavailable") {
		return { ok: false, message: "Change tracking is not available." };
	}
	const reverted = result.reverted?.length ?? 0;
	const conflicts = result.conflicts?.length ?? 0;
	const skipped = result.skipped?.length ?? 0;
	const failed = result.failed?.length ?? 0;
	if (result.result === "conflict") {
		return {
			ok: false,
			message: `${conflicts} file${conflicts === 1 ? "" : "s"} changed after the agent's edits. Nothing was undone.`,
		};
	}
	const parts = [`Undid ${reverted} change${reverted === 1 ? "" : "s"}.`];
	if (skipped) parts.push(`${skipped} file${skipped === 1 ? "" : "s"} skipped (no saved copy).`);
	if (failed) parts.push(`${failed} failed and were left as they were.`);
	return { ok: failed === 0, message: parts.join(" ") };
}

/** Display path relative to the workspace when it lives inside it. */
export function displayPath(filePath: string, cwd?: string): string {
	if (!cwd) return filePath;
	const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
	const base = norm(cwd);
	const full = norm(filePath);
	const caseFold = /^[a-zA-Z]:/.test(base);
	const prefix = `${base}/`;
	const starts = caseFold
		? full.toLowerCase().startsWith(prefix.toLowerCase())
		: full.startsWith(prefix);
	return starts ? full.slice(prefix.length) : filePath;
}
