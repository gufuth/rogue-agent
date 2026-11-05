import { parseTimestamp } from "@/hooks/use-session-history";

type NeedsYouThread = {
	id: string;
	status: string;
	startedAt?: string;
	workspacePath?: string;
};

export type NeedsYouEntry<T extends NeedsYouThread> = {
	thread: T;
	reason: "failed" | "finished";
};

/**
 * Sessions that are waiting on a person: failed runs first, then finished runs
 * nobody has opened yet, newest first inside each group.
 */
export function needsYouEntries<T extends NeedsYouThread>(
	threads: readonly T[],
	unreadSessionIds: ReadonlySet<string>,
	limit = 8,
): NeedsYouEntry<T>[] {
	const entries: NeedsYouEntry<T>[] = [];
	for (const thread of threads) {
		if (thread.status === "failed") entries.push({ thread, reason: "failed" });
		else if (unreadSessionIds.has(thread.id) && thread.status !== "running") {
			entries.push({ thread, reason: "finished" });
		}
	}
	entries.sort((a, b) => {
		if (a.reason !== b.reason) return a.reason === "failed" ? -1 : 1;
		return parseTimestamp(b.thread.startedAt) - parseTimestamp(a.thread.startedAt);
	});
	return entries.slice(0, limit);
}
