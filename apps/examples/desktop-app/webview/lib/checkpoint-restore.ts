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
	const slashed = path.replace(/\\/g, "/").toLowerCase();
	const absolute = slashed.startsWith("/") || /^[a-z]:\//.test(slashed);
	const out: string[] = [];
	for (const part of slashed.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === ".." && out.length > 0 && out[out.length - 1] !== "..") {
			out.pop();
		} else {
			out.push(part);
		}
	}
	return `${absolute && !/^[a-z]:$/.test(out[0] ?? "") ? "/" : ""}${out.join("/")}`;
}

function isAbsolute(normalized: string): boolean {
	return normalized.startsWith("/") || /^[a-z]:(\/|$)/.test(normalized);
}

/**
 * Wave 10: compare canonical full paths. Two paths that are both absolute, or
 * both relative, must be equal. Only a relative path (as the edit log keeps
 * it) may be matched against an absolute one (as the compare keeps it), and
 * then it must be the whole tail of that path, not just a shared file name.
 */
function samePath(a: string, b: string): boolean {
	const left = normalizePath(a);
	const right = normalizePath(b);
	if (left === right) return true;
	const leftAbs = isAbsolute(left);
	const rightAbs = isAbsolute(right);
	if (leftAbs === rightAbs) return false;
	const [relative, full] = leftAbs ? [right, left] : [left, right];
	return relative.length > 0 && full.endsWith(`/${relative}`);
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

/** Rewind menu option added in wave 2 (R5): shrink the chat from a point. */
export type CheckpointDialogMode = CheckpointRestoreMode | "summarize";

export const SUMMARIZE_LABEL = {
	title: "Summarize from here",
	detail:
		"Later messages leave this chat and are replaced by a short summary, so the thread continues with less to carry. Your files stay as they are.",
} as const;

type SummarySource = { role: string; content: string };

function clip(text: string, max: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/**
 * A short, plain digest of everything said after a checkpoint's prompt: what
 * was asked, and the last thing the agent said in answer to each ask. No model
 * call, so it is instant and free; the agent gets it as the next message.
 */
export function summarizeFromHere(
	messages: readonly SummarySource[],
	startIndex: number,
): string {
	const asks: Array<{ ask: string; answer: string }> = [];
	for (let i = startIndex + 1; i < messages.length; i++) {
		const m = messages[i];
		if (m.role === "user" && m.content.trim()) {
			asks.push({ ask: clip(m.content, 240), answer: "" });
		} else if (m.role === "assistant" && m.content.trim() && asks.length > 0) {
			asks[asks.length - 1].answer = clip(m.content, 400);
		}
	}
	if (asks.length === 0) return "";
	const lines = [
		"Summary of what happened after this point (the full messages were removed to save space):",
		"",
	];
	asks.forEach((entry, index) => {
		lines.push(`${index + 1}. I asked: ${entry.ask}`);
		if (entry.answer) lines.push(`   You answered: ${entry.answer}`);
	});
	lines.push("", "Carry on from here. Do not repeat work already done.");
	return lines.join("\n");
}
