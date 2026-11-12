/**
 * When the Changes panel and the diff view close on their own (wave 14,
 * item 21). Their counts come from the tool calls of the chat, which are not
 * the authority: the edit journal can hold changes the tool calls do not show
 * (a long chat past its message cap, missing hook records, a delayed refresh
 * that reads zero). So a zero tool-derived count never closes the journal
 * backed Changes panel; only a change of session or the person does.
 */

/** The tool-derived diff view has nothing left to show. */
export function shouldCloseDiffView(toolDerivedLineCount: number): boolean {
	return toolDerivedLineCount <= 0;
}

/** The Changes panel belonged to a session the pane no longer shows. */
export function shouldCloseChangesView(
	previousSessionId: string | null,
	sessionId: string | null,
): boolean {
	return previousSessionId !== null && previousSessionId !== sessionId;
}
