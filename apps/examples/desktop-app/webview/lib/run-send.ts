/**
 * The whole send, lifted out of page.tsx (wave 21).
 *
 * Waves 19 and 20 made every refusal answer `false`, but page.tsx handed the
 * composer `(prompt) => void handleSend(prompt)`, and `void` throws the answer
 * away: the composer saw `undefined` and emptied the box at once. The answer
 * must travel all the way: `false` when the message was not taken (the text
 * stays in the box), `true` when the runtime took it.
 */
import { type BeganSend, beginSend } from "./send-guard";

type RestoreHandle = {
	(text: string): boolean;
	refused: boolean;
	restoreKeepingCopy: (text: string) => boolean;
	accepted: () => void;
};

export type RunSendDeps<F> = {
	attachments: F[];
	cloudMissingRepo: boolean;
	spendBlocked: () => boolean;
	sessionId?: string | null;
	/** Saves the safety copy and empties the box (use-prompt-draft). */
	clearPromptForSend: (submission: {
		text: string;
		sessionId?: string | null;
		attachmentCount?: number;
	}) => RestoreHandle;
	onThreadStarted?: () => void;
	showQueueFullToast: () => void;
	showCopyRefusedToast: () => void;
	clearAttachments: () => void;
	reattach: (files: F[]) => void;
	sendPrompt: (
		text: string,
		files: F[],
		options: {
			onAccepted: () => void;
			onOutcomeUnknown: () => void;
			onHubInterrupted: () => void;
		},
	) => Promise<boolean>;
};

/**
 * Resolves `false` when the message was not taken and its text must stay in
 * (or go back to) the box, `true` when the runtime took it.
 */
export async function runSend<F>(
	prompt: string,
	deps: RunSendDeps<F>,
): Promise<boolean> {
	const trimmed = prompt.trim();
	const toSend = [...deps.attachments];
	const begun: BeganSend<RestoreHandle> = beginSend({
		trimmed,
		attachmentCount: toSend.length,
		cloudMissingRepo: deps.cloudMissingRepo,
		spendBlocked: deps.spendBlocked,
		sessionId: deps.sessionId,
		clearPromptForSend: (submission) => {
			deps.onThreadStarted?.();
			return deps.clearPromptForSend(submission);
		},
	});
	if (begun.refused === "queue-full") deps.showQueueFullToast();
	if (begun.refused === "copy-refused") deps.showCopyRefusedToast();
	if (begun.refused) return false;
	const restorePrompt = begun.restore;
	deps.clearAttachments();
	// Wave 15, item 1: when the connection dropped before the helper answered,
	// the prompt may not have arrived. The saved copy stays until the helper's
	// transcript shows it (use-chat-session).
	let outcomeUnknown = false;
	// Wave 16, f15: the helper restarted mid-send and the chat asks the user to
	// send again. The text goes back in the box as a draft (never sent by
	// itself) and the saved copy stays.
	let hubInterrupted = false;
	const promptTaken = await deps.sendPrompt(trimmed, toSend, {
		onAccepted: () => {
			if (!hubInterrupted) restorePrompt.accepted();
		},
		onOutcomeUnknown: () => {
			outcomeUnknown = true;
		},
		onHubInterrupted: () => {
			hubInterrupted = true;
			if (restorePrompt.restoreKeepingCopy(trimmed)) {
				deps.reattach(toSend);
			}
		},
	});
	if (promptTaken && !outcomeUnknown && !hubInterrupted) {
		restorePrompt.accepted();
	}
	// The prompt never reached the runtime (e.g. the provider connection
	// failed): hand it back so the user can fix the provider and resend without
	// retyping, but only if this pane still owns the unchanged draft.
	if (!promptTaken && restorePrompt(trimmed)) {
		deps.reattach(toSend);
	}
	// The text is back in the box in both of these cases: do not let the
	// composer empty it.
	return Boolean(promptTaken) && !hubInterrupted;
}
