/**
 * When a chat pane may throw away the files chosen for its next message.
 * The app keeps those files above the pane (use-pending-attachments), so a
 * freshly mounted pane for a thread already holds that thread's files. Wiping
 * them on mount, or when the thread's own session is hydrated again, erased
 * attachments after the person went to another view and came back
 * (wave 14, item 16).
 */

/** A draft pane is reset: only a pane that already showed another thread is wiped. */
export function shouldClearAttachmentsOnPaneReset(
	previouslyResetThreadId: string | null,
	threadId: string,
): boolean {
	return previouslyResetThreadId !== null && previouslyResetThreadId !== threadId;
}

/**
 * A saved session is loaded into the pane: only a switch from one session to
 * a different one in this same pane wipes the files. The first load of a fresh
 * pane keeps whatever the thread had.
 */
export function shouldClearAttachmentsOnHydrate(
	previouslyHydratedSessionId: string | null,
	sessionId: string,
): boolean {
	return (
		previouslyHydratedSessionId !== null &&
		previouslyHydratedSessionId !== sessionId
	);
}
