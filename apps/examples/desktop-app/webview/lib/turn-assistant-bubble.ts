import type { ChatMessage } from "@/lib/chat-schema";

/**
 * When a turn ends and its final text has no live bubble to land in (a
 * generated image or a tool call reset the live bubble), the text may already
 * be on screen from streaming. This finds that earlier bubble so the final
 * text is not added a second time. Looks only at messages after the last user
 * message, so an older turn with the same words is never reused.
 */
export function findTurnAssistantBubbleWithText(
	messages: readonly ChatMessage[],
	text: string,
): string | undefined {
	const wanted = text.trim();
	if (!wanted) return undefined;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!message) continue;
		if (message.role === "user") return undefined;
		if (message.role === "assistant" && message.content.trim() === wanted) {
			return message.id;
		}
	}
	return undefined;
}
