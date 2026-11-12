/**
 * Small window events so the pane and the chat can talk without passing
 * handlers through the whole tree (same pattern as open-changes.ts).
 */
export const ROLL_BACK_EVENT = "rogue:roll-back-run";
export const SCROLL_TO_MESSAGE_EVENT = "rogue:scroll-to-message";

export function requestRollBack(runId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(ROLL_BACK_EVENT, { detail: { runId } }));
}

/** Scrolls the chat to a row. Rows carry data-message-id, so no handler is needed. */
export function scrollChatToMessage(messageId: string): boolean {
	if (typeof document === "undefined") return false;
	const row = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
	if (!row) return false;
	row.scrollIntoView({ block: "center", behavior: "smooth" });
	return true;
}
