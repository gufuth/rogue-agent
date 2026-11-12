/**
 * A message that is on its way to the runtime but not yet accepted by it.
 *
 * Sending clears the composer and its saved draft at once, then waits for the
 * session to start, attachments to be read and the connection to be up. A crash
 * in any of those waits used to lose the text. Now the text is written here
 * first, removed only when the runtime accepts the message, and after a crash it
 * is put back in the composer as a draft. It is never sent again by itself.
 * Wave 13, item 4.
 */
import { guardedStorage } from "./guarded-storage";

const KEY = "ra.pendingSend.v1";
/**
 * Wave 16 (B1): a saved copy is never thrown away to make room. When this many
 * sends are still waiting, the next one is refused before the composer clears.
 */
export const PENDING_SUBMISSION_LIMIT = 20;

export type PendingSubmission = {
	id: string;
	threadId: string;
	sessionId: string | null;
	text: string;
	attachmentCount: number;
	createdAt: number;
};

let counter = 0;
const newId = () => `pending-${Date.now().toString(36)}-${(counter++).toString(36)}`;

function isRecord(value: unknown): value is PendingSubmission {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	return typeof v.id === "string" && typeof v.text === "string" && typeof v.threadId === "string";
}

export function readPendingSubmissions(): PendingSubmission[] {
	try {
		const raw = guardedStorage.getItem(KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
	} catch {
		return [];
	}
}

function write(records: PendingSubmission[]): void {
	try {
		if (records.length === 0) guardedStorage.removeItem(KEY);
		else guardedStorage.setItem(KEY, JSON.stringify(records));
	} catch {
		// Storage refused; the text still lives in memory for this run.
	}
}

export function pendingSubmissionsFull(): boolean {
	return readPendingSubmissions().length >= PENDING_SUBMISSION_LIMIT;
}

export function savePendingSubmission(input: {
	threadId: string;
	sessionId?: string | null;
	text: string;
	attachmentCount?: number;
}): PendingSubmission | null {
	if (!input.text.trim()) return null;
	// The same text sent again from the same chat replaces its earlier saved
	// copy (for example after a helper restart), so a resend does not leave a
	// stale duplicate behind.
	const earlier = readPendingSubmissions().filter(
		(r) => !(r.threadId === input.threadId && r.text === input.text),
	);
	if (earlier.length >= PENDING_SUBMISSION_LIMIT) return null;
	const record: PendingSubmission = {
		id: newId(),
		threadId: input.threadId,
		sessionId: input.sessionId ?? null,
		text: input.text,
		attachmentCount: input.attachmentCount ?? 0,
		createdAt: Date.now(),
	};
	write([...earlier, record]);
	return record;
}

/** Remove one record, only if it is still there. */
export function clearPendingSubmission(id: string): void {
	const all = readPendingSubmissions();
	if (!all.some((r) => r.id === id)) return;
	write(all.filter((r) => r.id !== id));
}

/** Read every record and remove them (they are about to become a draft). */
export function takePendingSubmissions(): PendingSubmission[] {
	const all = readPendingSubmissions();
	if (all.length > 0) write([]);
	return all;
}
