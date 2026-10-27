/** Shapes shared by the checkpoint restore dialog and the chat session hook. */

export type CheckpointRestoreMode = "both" | "files" | "chat";

export type CheckpointCompareFile = {
	path: string;
	status: "added" | "deleted" | "modified";
	additions: number;
	deletions: number;
	before?: string;
	after?: string;
	truncated?: boolean;
};

export type CheckpointCompare = {
	sessionId: string;
	checkpointRunCount: number;
	files: CheckpointCompareFile[];
	total: number;
};

export type RestoreJournalEntry = {
	id: string;
	cwd: string;
	sessionId: string;
	checkpointRunCount: number;
	mode: CheckpointRestoreMode | "undo";
	state: "started" | "finished" | "failed" | "undone";
	startedAt: string;
	finishedAt?: string;
};

export const RESTORE_MODE_LABELS: Record<
	CheckpointRestoreMode,
	{ title: string; detail: string }
> = {
	both: {
		title: "Files and chat",
		detail: "Files go back to this point and later messages leave this chat.",
	},
	files: {
		title: "Files only",
		detail: "Files go back to this point. The chat stays as it is.",
	},
	chat: {
		title: "Chat only",
		detail: "Later messages leave this chat. Your files stay as they are.",
	},
};

/** Confirmation text after a files-only restore (Rogue Agent build 24). */
export const FILES_RESTORED_TEXT =
	"Your files are back to how they were at this checkpoint. The chat is unchanged. You can undo this from the same checkpoint.";

function normalizePath(path: string): string {
	return path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function samePath(a: string, b: string): boolean {
	const left = normalizePath(a);
	const right = normalizePath(b);
	return (
		left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`)
	);
}

/**
 * Rogue Agent build 24: after a files restore the edit log still lists edits
 * that were taken back. Keep only the agent's files that still differ from the
 * session's first checkpoint, counted from the real files. Files the agent
 * never touched are left out, so the header still means "this chat's edits".
 */
export function reconcileDiffsWithWorkspace<
	T extends { path: string; additions: number; deletions: number },
>(
	fileDiffs: readonly T[],
	compare: Pick<CheckpointCompare, "files">,
): { fileDiffs: T[]; summary: { additions: number; deletions: number } } {
	const kept: T[] = [];
	for (const diff of fileDiffs) {
		const now = compare.files.find((file) => samePath(file.path, diff.path));
		if (!now) continue;
		kept.push({ ...diff, additions: now.additions, deletions: now.deletions });
	}
	const summary = kept.reduce(
		(acc, diff) => ({
			additions: acc.additions + diff.additions,
			deletions: acc.deletions + diff.deletions,
		}),
		{ additions: 0, deletions: 0 },
	);
	return { fileDiffs: kept, summary };
}

/** Plain words for what a file restore would do to one file. */
export function compareStatusLabel(status: CheckpointCompareFile["status"]) {
	switch (status) {
		case "added":
			return "New since this point";
		case "deleted":
			return "Deleted since this point";
		default:
			return "Changed since this point";
	}
}
