import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { guardedStorage } from "../lib/guarded-storage";
import {
	clearPendingSubmission,
	savePendingSubmission,
	takePendingSubmissions,
} from "../lib/pending-submission";

const LEGACY_DRAFT_KEY = "ra.draft.latest";
const DRAFTS_KEY = "ra.drafts.v2";

type DraftEntry = { value: string; at: number };

/**
 * Every unsent draft is kept under its own thread id (wave 14, item 4), so
 * typing in or sending from thread B can never erase thread A's durable copy.
 * Thread ids are new on every launch, so after a restart the drafts left by
 * the last run wait in a pool and each new chat claims one, oldest first.
 */
let pool: Array<{ id: string; value: string }> | undefined;
let pendingPrefix: string[] = [];
const claims = new Map<string, { value: string; fromSend: boolean } | null>();

function readDrafts(): Record<string, DraftEntry> {
	try {
		const raw = guardedStorage.getItem(DRAFTS_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : null;
		if (!parsed || typeof parsed !== "object") return {};
		const out: Record<string, DraftEntry> = {};
		for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
			const e = entry as { value?: unknown; at?: unknown } | null;
			if (e && typeof e.value === "string" && e.value) {
				out[id] = { value: e.value, at: typeof e.at === "number" ? e.at : 0 };
			}
		}
		return out;
	} catch {
		return {};
	}
}

function writeDrafts(all: Record<string, DraftEntry>): void {
	try {
		if (Object.keys(all).length === 0) guardedStorage.removeItem(DRAFTS_KEY);
		else guardedStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
	} catch {
		// The drafts still live in memory for this run.
	}
}

/** Called once per run, before this run writes anything. */
function ensureLoaded(): void {
	if (pool !== undefined) return;
	pool = [];
	try {
		const all = readDrafts();
		// A draft saved by an older build under one shared key.
		const legacyRaw = guardedStorage.getItem(LEGACY_DRAFT_KEY);
		if (legacyRaw) {
			const legacy = JSON.parse(legacyRaw) as { value?: unknown };
			if (typeof legacy.value === "string" && legacy.value) {
				all["legacy"] = { value: legacy.value, at: 0 };
			}
			guardedStorage.removeItem(LEGACY_DRAFT_KEY);
		}
		pool = Object.entries(all)
			.sort((a, b) => a[1].at - b[1].at)
			.map(([id, e]) => ({ id, value: e.value }));
		// A message that was on its way when the app stopped (wave 13, item 4).
		// It goes back in the box as a draft; it is never sent again by itself.
		pendingPrefix = takePendingSubmissions()
			.map((r) => r.text)
			.filter(Boolean);
	} catch {
		pool = [];
	}
}

function recoverLatestDraft(threadId: string): { value: string; fromSend: boolean } | null {
	ensureLoaded();
	if (claims.has(threadId)) return claims.get(threadId) ?? null;
	const orphan = pool?.shift();
	const unsent = pendingPrefix;
	pendingPrefix = [];
	const draft = orphan?.value ?? "";
	const value = [...unsent, ...(draft && !unsent.includes(draft) ? [draft] : [])].join("\n\n");
	if (!value) {
		claims.set(threadId, null);
		return null;
	}
	const claim = { value, fromSend: unsent.length > 0 };
	claims.set(threadId, claim);
	// Moved under this chat's own id at once, so a second crash keeps it too.
	const all = readDrafts();
	if (orphan) delete all[orphan.id];
	all[threadId] = { value, at: Date.now() };
	writeDrafts(all);
	return claim;
}

function rememberDraft(threadId: string, value: string): void {
	ensureLoaded();
	// Any edit means the person is past the recovered text.
	claims.set(threadId, null);
	try {
		const all = readDrafts();
		if (value) all[threadId] = { value, at: Date.now() };
		else delete all[threadId];
		writeDrafts(all);
	} catch {
		// The draft still lives in memory for this run.
	}
}

/** Test helper: pretend the app just started. */
export function resetPromptDraftRecoveryForTests(): void {
	pool = undefined;
	pendingPrefix = [];
	claims.clear();
}

/**
 * Test helper: pretend the app just started AND the first chat has already
 * opened. Loads the recovery pool now, so a message queued afterwards is not
 * swallowed by the first chat that mounts. Call after clearing storage.
 */
export function startPromptDraftRecoveryForTests(): void {
	resetPromptDraftRecoveryForTests();
	ensureLoaded();
}

/**
 * Keeps drafts outside the keyed chat pane so navigation can safely unmount it.
 * Keystrokes only update the ref/cache; external edits also update the composer.
 * The caller remounts this hook when the thread changes.
 */
export function usePromptDraft(drafts: Map<string, string>, threadId: string) {
	const [recovered] = useState(() =>
		drafts.has(threadId) ? null : recoverLatestDraft(threadId),
	);
	const recoveredText = recovered?.value ?? null;
	const promptInputRef = useRef(drafts.get(threadId) ?? recoveredText ?? "");
	if (recoveredText && !drafts.has(threadId)) drafts.set(threadId, recoveredText);
	const mountedRef = useRef(true);
	const revisionRef = useRef(0);
	useLayoutEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			revisionRef.current += 1;
		};
	}, []);
	const [promptDraft, setPromptDraft] = useState(() => ({
		version: 0,
		value: promptInputRef.current,
	}));
	const handlePromptInputChange = useCallback(
		(value: string) => {
			if (!mountedRef.current) return;
			// The composer echoes external replacements. Those acknowledgements
			// aren't new edits and must not invalidate a pending send's recovery.
			if (promptInputRef.current !== value) revisionRef.current += 1;
			promptInputRef.current = value;
			if (value) {
				drafts.set(threadId, value);
			} else {
				drafts.delete(threadId);
			}
			rememberDraft(threadId, value);
		},
		[drafts, threadId],
	);
	const setPromptInput = useCallback(
		(value: string) => {
			if (!mountedRef.current) return;
			// Even an equal-valued external replacement supersedes pending work.
			revisionRef.current += 1;
			handlePromptInputChange(value);
			setPromptDraft((prev) => ({ version: prev.version + 1, value }));
		},
		[handlePromptInputChange],
	);
	const clearPromptForSend = useCallback(
		(submission?: { text: string; sessionId?: string | null; attachmentCount?: number }) => {
			// Written first: once the draft is cleared this is the only copy until
			// the runtime accepts the message (wave 13, item 4).
			const pending = submission
				? savePendingSubmission({
						threadId,
						sessionId: submission.sessionId ?? null,
						text: submission.text,
						attachmentCount: submission.attachmentCount,
					})
				: null;
			// Wave 19 (f22): a send with text but no saved copy (the waiting list is
			// full) must not clear the box, or the text would exist nowhere.
			if (submission?.text.trim() && !pending) {
				return Object.assign((_value: string): boolean => false, {
					refused: true as boolean,
					restoreKeepingCopy: (_value: string): boolean => false,
					accepted: () => {},
				});
			}
			setPromptInput("");
			const revision = revisionRef.current;
			const putBack = (value: string, dropSavedCopy: boolean): boolean => {
				if (
					!mountedRef.current ||
					revisionRef.current !== revision ||
					promptInputRef.current.trim() !== ""
				) {
					// The text could not go back to the box; keep the saved copy.
					return false;
				}
				setPromptInput(value);
				if (dropSavedCopy && pending) clearPendingSubmission(pending.id);
				return true;
			};
			const restore = (value: string): boolean => putBack(value, true);
			return Object.assign(restore, {
				refused: false as boolean,
				/**
				 * Wave 16 (f15): the helper restarted mid-send and the chat asks the
				 * user to send again. Put the text back as a draft (never sent by
				 * itself) but keep the saved copy until the send is confirmed.
				 */
				restoreKeepingCopy: (value: string): boolean => putBack(value, false),
				/** The runtime has the message: the saved copy is no longer needed. */
				accepted: () => {
					if (pending) clearPendingSubmission(pending.id);
				},
			});
		},
		[setPromptInput, threadId],
	);

	return {
		/** True when this chat opened with text brought back from the last run. */
		recoveredDraft: recoveredText !== null,
		/** True when that text is a message that did not finish sending last run. */
		recoveredPendingSend: recovered?.fromSend === true,
		promptInputRef,
		promptDraft,
		setPromptInput,
		handlePromptInputChange,
		clearPromptForSend,
	};
}
