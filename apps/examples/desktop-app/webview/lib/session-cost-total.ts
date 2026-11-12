/**
 * Wave 15, item 8 (B4): the cost shown for a chat is a running total kept
 * apart from the message window on screen. The window keeps the last 800
 * messages; summing only the window made the cost go down once old messages
 * dropped out. Each message's cost is remembered by its id, so a message that
 * leaves the window still counts, and the total never goes down while the chat
 * is open.
 */
import type { ChatMessage } from "@/lib/chat-schema";

export type SessionCostTotal = { totalCostUsd: number; estimatedCostUsd: number };

export function createSessionCostTotal() {
	let owner: string | null = null;
	const seen = new Map<string, { cost: number; estimated: number }>();
	return {
		/** Adds the costs in `messages` (this chat's) to the running total and returns it. */
		observe(sessionId: string | null, messages: ChatMessage[]): SessionCostTotal | undefined {
			if (!sessionId) return undefined;
			if (owner !== sessionId) {
				owner = sessionId;
				seen.clear();
			}
			for (const message of messages) {
				if (message.sessionId !== sessionId) continue;
				const meta = message.meta;
				if (!meta || typeof meta.totalCost !== "number") continue;
				const before = seen.get(message.id);
				// A later figure for the same message replaces the earlier one, but
				// never lowers it.
				seen.set(message.id, {
					cost: Math.max(before?.cost ?? 0, meta.totalCost),
					estimated: Math.max(
						before?.estimated ?? 0,
						typeof meta.estimatedCost === "number" ? meta.estimatedCost : 0,
					),
				});
			}
			if (seen.size === 0) return undefined;
			let totalCostUsd = 0;
			let estimatedCostUsd = 0;
			for (const v of seen.values()) {
				totalCostUsd += v.cost;
				estimatedCostUsd += v.estimated;
			}
			return { totalCostUsd, estimatedCostUsd };
		},
		reset() {
			owner = null;
			seen.clear();
		},
	};
}
