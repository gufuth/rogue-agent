/**
 * "Ask before running commands and edits" (Settings > General).
 *
 * Off by default: tools run without asking, as they always have. When on, the
 * next session starts with tool auto-approval off, so every tool call waits on
 * the approval card. A running session keeps the value it started with; the
 * sidecar sets tool policies only when a session starts (or is rebuilt).
 * Stored per browser, like the other General preferences.
 */

export const ASK_BEFORE_TOOLS_STORAGE_KEY = "cline.code.ask-before-tools.v1";

export function readAskBeforeTools(): boolean {
	try {
		return window.localStorage.getItem(ASK_BEFORE_TOOLS_STORAGE_KEY) === "true";
	} catch {
		return false;
	}
}

export function setAskBeforeTools(ask: boolean): boolean {
	try {
		if (ask) {
			window.localStorage.setItem(ASK_BEFORE_TOOLS_STORAGE_KEY, "true");
		} else {
			window.localStorage.removeItem(ASK_BEFORE_TOOLS_STORAGE_KEY);
		}
	} catch {
		// Without storage the choice cannot persist; report what is stored.
	}
	return readAskBeforeTools();
}

/** `autoApproveTools` for a session starting now. */
export function autoApproveToolsForNewSession(): boolean {
	return !readAskBeforeTools();
}
