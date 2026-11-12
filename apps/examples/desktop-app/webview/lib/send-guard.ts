/**
 * The checks and the first step of a send, in one place (wave 20, item 2).
 *
 * The composer clears the message box unless the send answers exactly `false`.
 * handleSend used to give up with a bare `return` (undefined) on its refusals,
 * so a refused send still emptied the box. Every refusal here must make
 * handleSend `return false`; the test drives the real composer through this
 * same function.
 */
import { pendingSubmissionsFull } from "./pending-submission";

export type SendRefusal =
	| "empty"
	| "cloud-repo"
	| "spend"
	| "queue-full"
	| "copy-refused";

type Submission = {
	text: string;
	sessionId?: string | null;
	attachmentCount?: number;
};

export type BeganSend<R> =
	| { refused: SendRefusal; restore?: undefined }
	| { refused: null; restore: R };

/**
 * Runs the refusals in order, then saves the safety copy and empties the box
 * (`clearPromptForSend`). Returns why the send was refused (the box is left
 * alone), or the restore handle of a send that is under way.
 */
export function beginSend<R extends { refused: boolean }>(input: {
	trimmed: string;
	attachmentCount: number;
	/** A cloud chat with no session and no repository address yet. */
	cloudMissingRepo: boolean;
	spendBlocked: () => boolean;
	clearPromptForSend: (submission: Submission) => R;
	sessionId?: string | null;
}): BeganSend<R> {
	if (!input.trimmed && input.attachmentCount === 0) return { refused: "empty" };
	if (input.cloudMissingRepo) return { refused: "cloud-repo" };
	if (input.spendBlocked()) return { refused: "spend" };
	// Wave 16 (B1): too many sends are still waiting to be confirmed.
	if (input.trimmed && pendingSubmissionsFull()) return { refused: "queue-full" };
	const restore = input.clearPromptForSend({
		text: input.trimmed,
		sessionId: input.sessionId ?? null,
		attachmentCount: input.attachmentCount,
	});
	// Wave 19 (f22): the safety copy was refused; the box was left alone.
	if (restore.refused) return { refused: "copy-refused" };
	return { refused: null, restore };
}
