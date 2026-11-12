import { parseTimestamp } from "@/hooks/use-session-history";

type NeedsYouThread = {
	id: string;
	status: string;
	startedAt?: string;
	workspacePath?: string;
};

export type NeedsYouEntry<T extends NeedsYouThread> = {
	thread: T;
	reason: "failed" | "waiting";
};

/** A failed run stops asking for you after a day; a week-old failure is history. */
export const FAILED_NEEDS_YOU_MS = 24 * 60 * 60 * 1000;

/**
 * Wave 8, item 7: when a session "needs you". Only two things count: a run
 * that failed in the last day, and a session with an approval or question
 * actually open (`waitingSessionIds`, from the app's own pending-input state).
 * A finished run nobody has opened is NOT waiting on you; it stays under Done
 * with its unread dot, however old or new it is.
 */
export function needsYouReason(
	thread: NeedsYouThread,
	now: number = Date.now(),
	waitingSessionIds?: ReadonlySet<string>,
): "failed" | "waiting" | null {
	if (waitingSessionIds?.has(thread.id) && thread.status !== "completed") return "waiting";
	if (thread.status !== "failed") return null;
	const started = parseTimestamp(thread.startedAt);
	// No start time known: keep it in view rather than hide a real failure.
	return !(started > 0) || now - started <= FAILED_NEEDS_YOU_MS ? "failed" : null;
}

/**
 * Sessions that are waiting on a person: ones with an open approval or
 * question first, then runs that failed in the last day, newest first inside
 * each group. The unread set is accepted for call-site compatibility but no
 * longer decides anything.
 */
export function needsYouEntries<T extends NeedsYouThread>(
	threads: readonly T[],
	_unreadSessionIds: ReadonlySet<string>,
	limit = 8,
	now: number = Date.now(),
	waitingSessionIds?: ReadonlySet<string>,
): NeedsYouEntry<T>[] {
	const entries: NeedsYouEntry<T>[] = [];
	for (const thread of threads) {
		const reason = needsYouReason(thread, now, waitingSessionIds);
		if (reason) entries.push({ thread, reason });
	}
	entries.sort((a, b) => {
		if (a.reason !== b.reason) return a.reason === "waiting" ? -1 : 1;
		return parseTimestamp(b.thread.startedAt) - parseTimestamp(a.thread.startedAt);
	});
	return entries.slice(0, limit);
}
