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
