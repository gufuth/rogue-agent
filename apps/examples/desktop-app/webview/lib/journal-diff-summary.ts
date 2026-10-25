/**
 * Header "+N -M" chip numbers taken from the edit journal, so they follow
 * undo. The session's tool-call log only ever grows, which is why the chip
 * used to stay at "+3 -0" after "Undo all". Only changes that are still in
 * effect count; undone and failed ones do not.
 */
import {
	type FileChangeContent,
	type FileChangeView,
	isActiveChange,
} from "@/lib/file-changes";

export type JournalDiffSummary = { additions: number; deletions: number };

function lineCounts(text: string): Map<string, number> {
	const counts = new Map<string, number>();
	if (text.length === 0) return counts;
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (lines[lines.length - 1] === "") lines.pop();
	for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
	return counts;
}

/**
 * Lines added and removed between two texts, counted as a multiset: a line
 * that appears more often after than before is an addition, and the reverse
 * is a deletion. A moved line costs nothing. Close enough for a header chip.
 */
export function lineDelta(
	before: string | null | undefined,
	after: string | null | undefined,
): JournalDiffSummary {
	const was = lineCounts(before ?? "");
	const now = lineCounts(after ?? "");
	let additions = 0;
	let deletions = 0;
	for (const [line, n] of now) additions += Math.max(0, n - (was.get(line) ?? 0));
	for (const [line, n] of was) deletions += Math.max(0, n - (now.get(line) ?? 0));
	return { additions, deletions };
}

/** Cache key: a change's numbers are fixed once recorded, so id is enough. */
export type ChangeDeltaCache = Map<string, JournalDiffSummary>;

/**
 * Sums the active changes. Returns null when there is nothing to base a number
 * on (no journal records at all), so the caller can keep its old figure. A
 * session whose changes were all undone returns 0 and 0, not null.
 */
export function summarizeJournal(
	changes: readonly FileChangeView[],
	cache: ChangeDeltaCache,
): JournalDiffSummary | null | "needs_content" {
	if (changes.length === 0) return null;
	let additions = 0;
	let deletions = 0;
	for (const change of changes) {
		if (!isActiveChange(change)) continue;
		const known = cache.get(change.id);
		if (!known) return "needs_content";
		additions += known.additions;
		deletions += known.deletions;
	}
	return { additions, deletions };
}

type Client = {
	list: (
		sessionId: string,
	) => Promise<{ enabled: boolean; changes: FileChangeView[] }>;
	content: (sessionId: string, changeId: string) => Promise<FileChangeContent>;
};

/**
 * One refresh: list the journal, fetch the content of any active change not
 * yet counted, then sum. Returns null when the journal is off or empty.
 */
export async function loadJournalDiffSummary(
	client: Client,
	sessionId: string,
	cache: ChangeDeltaCache,
): Promise<JournalDiffSummary | null> {
	const res = await client.list(sessionId);
	if (!res || res.enabled === false || !Array.isArray(res.changes)) return null;
	for (const change of res.changes) {
		if (!isActiveChange(change) || cache.has(change.id)) continue;
		let content: FileChangeContent | null = null;
		try {
			content = await client.content(sessionId, change.id);
		} catch {
			content = null;
		}
		if (content?.result === "ok" && !content.binary) {
			cache.set(change.id, lineDelta(content.before, content.after));
		} else {
			// Unreadable or binary: count it as one touched line so the chip is
			// not silently lower than the change list.
			cache.set(change.id, {
				additions: change.op === "delete" ? 0 : 1,
				deletions: change.op === "create" ? 0 : change.op === "delete" ? 1 : 0,
			});
		}
	}
	const sum = summarizeJournal(res.changes, cache);
	return sum === "needs_content" ? null : sum;
}
