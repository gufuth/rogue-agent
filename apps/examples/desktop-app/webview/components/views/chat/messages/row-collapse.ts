import { describeCommandsPlain, FALLBACK_DONE } from "@/lib/command-plain";
import type { ChatMessage } from "@/lib/chat-schema";
import type { ChatLevel } from "@/lib/chat-level";
import { failedRowLabel } from "@/lib/failed-label";
import { buildToolPresentation } from "./tool-summaries";

export type CollapsedRow = {
	message: ChatMessage;
	/** How many same-named rows in a row this one stands for (1 = just itself). */
	count: number;
};

/** The plain sentence a finished, working row shows; null for rows that must stay as they are. */
function plainLabel(message: ChatMessage): string | null {
	const { payload, summary, inProgress, toolName } = buildToolPresentation(message);
	if (inProgress || payload?.isError || summary.failed === true) return null;
	if (summary.kind === "command") {
		const sources = summary.items.flatMap((item) => (item.type === "command" ? [item.command] : []));
		return describeCommandsPlain(sources.length > 0 ? sources : summary.details, "done");
	}
	// Edits, reads and other rows keep their own wording and are never merged.
	void toolName;
	return null;
}

/** What a red row says it could not do; null when the row did not fail. */
export function failedKey(message: ChatMessage): string | null {
	const { payload, summary, inProgress } = buildToolPresentation(message);
	if (inProgress) return null;
	if (!(payload?.isError || summary.failed === true)) return null;
	if (summary.kind === "command") {
		const sources = summary.items.flatMap((item) => (item.type === "command" ? [item.command] : []));
		return `command:${describeCommandsPlain(sources.length > 0 ? sources : summary.details, "done")}`;
	}
	return `step:${failedRowLabel(summary.labelParts.map((part) => part.text).join(""))}`;
}

/**
 * Item 3: no bare rows, and a same-name streak is one line. Running and
 * file-change rows always stay. At Everything nothing is folded; at Quiet and
 * Normal a run of finished commands with the same plain name becomes one row
 * with a count, and a command that only has the fallback name ("Ran a
 * command") is folded into the count of other steps.
 *
 * Wave 8, item 4: the same holds for red rows. Identical failed rows in a row
 * become one red row with a count (the latest one stays, so its "Try to fix"
 * button is still there). One failed row on its own is never folded away.
 */
export function collapseRows(
	messages: readonly ChatMessage[],
	level: ChatLevel,
): { rows: CollapsedRow[]; hidden: number } {
	if (level === "everything") return { rows: messages.map((message) => ({ message, count: 1 })), hidden: 0 };
	const rows: CollapsedRow[] = [];
	let hidden = 0;
	let lastLabel: string | null = null;
	let lastFailed: string | null = null;
	for (const message of messages) {
		const failed = failedKey(message);
		if (failed !== null) {
			const prev = rows[rows.length - 1];
			if (prev && lastFailed === failed) {
				prev.count += 1;
				prev.message = message;
				continue;
			}
			rows.push({ message, count: 1 });
			lastFailed = failed;
			lastLabel = null;
			continue;
		}
		lastFailed = null;
		const label = plainLabel(message);
		if (label === FALLBACK_DONE) {
			hidden += 1;
			continue;
		}
		const prev = rows[rows.length - 1];
		if (label !== null && label === lastLabel && prev) {
			prev.count += 1;
			continue;
		}
		rows.push({ message, count: 1 });
		lastLabel = label;
	}
	return { rows, hidden };
}
