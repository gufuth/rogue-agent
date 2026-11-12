/**
 * A button inside the transcript (like "Try to fix") asks the app to send a
 * plain message as the owner. The app shell listens (page.tsx) and sends it
 * through the normal path, so the message is visible in the chat and nothing
 * is sent behind their back.
 */
export const SEND_PROMPT_EVENT = "rogue:send-prompt";

export const TRY_TO_FIX_MESSAGE = "That step did not work. Try another way.";

export function requestSendPrompt(text: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(SEND_PROMPT_EVENT, { detail: { text } }));
}
