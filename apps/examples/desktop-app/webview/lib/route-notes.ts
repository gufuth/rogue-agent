import type { ChatMessage } from "@/lib/chat-schema";

/**
 * One plain line when the agent's route changed between two replies of a
 * chat: a different model, or the same model served by a different upstream
 * provider. The app already tells the user when it hands a task to another
 * model; this also covers the quiet case where OpenRouter itself served a
 * reply from somewhere else.
 */

type RouteMessage = Pick<ChatMessage, "id" | "role" | "meta">;

export type RouteNote = { messageId: string; text: string };

const clean = (value: string | undefined): string | undefined => {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
};

export function routeChangeNotes(
	messages: readonly RouteMessage[],
	nameOf: (modelId: string) => string = (id) => id,
): RouteNote[] {
	const notes: RouteNote[] = [];
	let previousModel: string | undefined;
	let previousServedBy: string | undefined;
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		const model = clean(message.meta?.modelId);
		const servedBy = clean(message.meta?.servedBy);
		if (!model && !servedBy) continue;
		if (model && previousModel && model !== previousModel) {
			notes.push({
				messageId: message.id,
				text: `The route changed: this reply came from ${nameOf(model)} (earlier replies came from ${nameOf(previousModel)}).`,
			});
		} else if (
			servedBy &&
			previousServedBy &&
			servedBy !== previousServedBy &&
			(!model || !previousModel || model === previousModel)
		) {
			notes.push({
				messageId: message.id,
				text: `The route changed: ${servedBy} served this reply, not ${previousServedBy}. Same model.`,
			});
		}
		if (model) previousModel = model;
		if (servedBy) previousServedBy = servedBy;
	}
	return notes;
}

/**
 * Notes belong on a reply the user can see. A change found in a reply that is
 * folded into a work block moves to the next visible reply.
 */
export function routeNotesForBubbles(
	messages: readonly RouteMessage[],
	bubbleIds: readonly string[],
	nameOf?: (modelId: string) => string,
): Map<string, string> {
	const order = new Map(messages.map((m, index) => [m.id, index]));
	const out = new Map<string, string>();
	for (const note of routeChangeNotes(messages, nameOf)) {
		const at = order.get(note.messageId) ?? -1;
		const target = bubbleIds.find((id) => (order.get(id) ?? -1) >= at);
		if (!target) continue;
		const existing = out.get(target);
		out.set(target, existing ? `${existing} ${note.text}` : note.text);
	}
	return out;
}
