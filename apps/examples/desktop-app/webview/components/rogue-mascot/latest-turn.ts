import {
	appNoteKind,
	isMachineryUserMessage,
} from "@/components/views/chat/messages/group-messages";
import type { ChatMessage } from "@/lib/chat-schema";

export type LatestTurnSummary = {
	/** The newest non-status row is a prompt the owner typed. */
	lastMessageIsUserPrompt: boolean;
	/** The latest turn has assistant text. */
	hasAssistantResult: boolean;
	/** The latest turn has an error row no later answer recovered from. */
	hasUnrecoveredError: boolean;
	/**
	 * The newest non-status row is the app's own retry resend
	 * (RETRY_CONTINUATION_PROMPT, sent by use-routing-engine retryNow after a
	 * temporary provider error) and nothing has answered it yet.
	 */
	isAwaitingRetryResend: boolean;
};

/**
 * Reads the latest turn (rows after the owner's newest prompt) for the mascot
 * mapping. App notes (retry resend, handoff note) and steering messages are
 * machinery, not turn boundaries, matching group-messages.ts. An error row is
 * recovered when assistant text follows it before the next owner prompt
 * (same rule as recoveredErrorIds).
 */
export function summarizeLatestTurn(
	messages: readonly ChatMessage[],
): LatestTurnSummary {
	let lastMessageIsUserPrompt = false;
	let isAwaitingRetryResend = false;
	let sawConversationRow = false;
	let hasAssistantResult = false;
	let hasUnrecoveredError = false;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role === "status") continue;
		const isOwnerPrompt =
			message.role === "user" && !isMachineryUserMessage(message);
		if (!sawConversationRow) {
			sawConversationRow = true;
			lastMessageIsUserPrompt = isOwnerPrompt;
			isAwaitingRetryResend = appNoteKind(message) === "retry";
		}
		if (isOwnerPrompt) break;
		if (message.role === "assistant" && message.content.trim()) {
			hasAssistantResult = true;
		} else if (message.role === "error" && !hasAssistantResult) {
			// Walking backwards: no assistant text after this error yet.
			hasUnrecoveredError = true;
		}
	}
	return {
		lastMessageIsUserPrompt,
		hasAssistantResult,
		hasUnrecoveredError,
		isAwaitingRetryResend,
	};
}
