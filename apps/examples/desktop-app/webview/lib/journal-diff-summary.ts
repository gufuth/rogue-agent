/**
 * Header "+N -M" chip numbers taken from the edit journal, so they follow
 * undo. The session's tool-call log only ever grows, which is why the chip
 * used to stay at "+3 -0" after "Undo all". Only changes that are still in
 * effect count; undone and failed ones do not.
 */
import type { SessionFileDiff } from "@/lib/session-diff";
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

export type JournalState = {
	summary: JournalDiffSummary | null;
	changes: FileChangeView[];
	/**
	 * True when a file's content could not be read this time. The figure then
	 * counts that file as one line, and the next refresh asks again (a failed
	 * read is never remembered). Wave 13, item 20.
	 */
	incomplete?: boolean;
};

/**
 * One refresh: list the journal, fetch the content of any active change not
 * yet counted, then sum. `summary` is null when the journal is off or empty.
 * `changes` is the journal list as read, so callers can tell which files were
 * undone.
 */
export async function loadJournalState(
	client: Client,
	sessionId: string,
	cache: ChangeDeltaCache,
): Promise<JournalState> {
	const res = await client.list(sessionId);
	if (!res || res.enabled === false || !Array.isArray(res.changes)) {
		return { summary: null, changes: [] };
	}
	// Figures for files whose read failed this time. They are used for this sum
	// only and never put in the cache.
	const stopgap = new Map<string, JournalDiffSummary>();
	let incomplete = false;
	for (const change of res.changes) {
		if (!isActiveChange(change) || cache.has(change.id)) continue;
		const oneLine: JournalDiffSummary = {
			additions: change.op === "delete" ? 0 : 1,
			deletions: change.op === "create" ? 0 : change.op === "delete" ? 1 : 0,
		};
		let content: FileChangeContent | null = null;
		try {
			content = await client.content(sessionId, change.id);
		} catch {
			stopgap.set(change.id, oneLine);
			incomplete = true;
			continue;
		}
		if (content?.result === "ok" && !content.binary) {
			cache.set(change.id, lineDelta(content.before, content.after));
		} else {
			// Binary or gone: count it as one touched line so the chip is not
			// silently lower than the change list. That answer is final.
			cache.set(change.id, oneLine);
		}
	}
	const sum = summarizeJournal(res.changes, new Map([...cache, ...stopgap]));
	return {
		summary: sum === "needs_content" ? null : sum,
		changes: res.changes,
		incomplete,
	};
}

export async function loadJournalDiffSummary(
	client: Client,
	sessionId: string,
	cache: ChangeDeltaCache,
): Promise<JournalDiffSummary | null> {
	return (await loadJournalState(client, sessionId, cache)).summary;
}

function normPath(path: string, cwd?: string): string {
	const slash = (v: string) => v.split("\\").join("/").replace(/\/+$/, "");
	let p = slash(path);
	const isAbs = /^([a-zA-Z]:)?\//.test(p);
	if (!isAbs && cwd) p = `${slash(cwd)}/${p}`;
	p = p.replace(/\/\.\//g, "/");
	return /^[a-zA-Z]:/.test(p) ? p.toLowerCase() : p;
}

/**
 * Drops files from the chip-opened diff when the journal says every recorded
 * change to them was undone. The diff itself is built from the session's
 * tool-call log, which never shrinks, so without this it kept listing a file
 * that "Undo this change" had already removed. A file with at least one active
 * change stays. Files the journal does not know are left alone. With no
 * journal changes the list is returned as is.
 */
export function withoutUndoneFiles(
	fileDiffs: readonly SessionFileDiff[],
	changes: readonly FileChangeView[],
	cwd?: string,
): SessionFileDiff[] {
	if (changes.length === 0) return [...fileDiffs];
	const active = new Set<string>();
	const undone = new Set<string>();
	for (const change of changes) {
		const key = normPath(change.path, cwd);
		if (isActiveChange(change)) active.add(key);
		else if (change.status === "reverted") undone.add(key);
	}
	return fileDiffs.filter((file) => {
		const key = normPath(file.path, cwd);
		return active.has(key) || !undone.has(key);
	});
}
