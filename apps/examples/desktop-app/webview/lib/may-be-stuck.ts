import { isMachineryUserMessage } from "@/components/views/chat/messages/group-messages";
import { parseToolPayload } from "@/components/views/chat/messages/tool-summaries";
import type { ChatMessage } from "@/lib/chat-schema";
import { isPlanToolName } from "@/lib/plan-state";

/** How many identical tries in a row count as "going round in circles". */
export const REPEAT_LIMIT = 3;

export type RepeatWarning = {
	/** Changes when the repeated step changes, so a dismissal only covers this loop. */
	key: string;
	count: number;
	text: string;
};

/**
 * The same step tried again and again in this run: the last three finished tool
 * calls have the same tool and the same input and all failed. Pure and local.
 * Never stops anything; the screen only asks the owner.
 */
export function detectRepeat(messages: readonly ChatMessage[]): RepeatWarning | null {
	let start = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as ChatMessage;
		if (m.role === "user" && !isMachineryUserMessage(m)) {
			start = i + 1;
			break;
		}
	}
	const calls: { sig: string; failed: boolean }[] = [];
	for (let i = start; i < messages.length; i++) {
		const m = messages[i] as ChatMessage;
		if (m.role !== "tool") continue;
		const payload = parseToolPayload(m.content);
		const name = m.meta?.toolName || payload?.toolName;
		if (!name || isPlanToolName(name) || payload?.result == null) continue;
		let input = "";
		try {
			input = JSON.stringify(payload.input ?? null);
		} catch {
			input = "";
		}
		calls.push({ sig: `${name}:${input}`, failed: payload.isError === true });
	}
	const tail = calls.slice(-REPEAT_LIMIT);
	if (tail.length < REPEAT_LIMIT) return null;
	const first = tail[0] as { sig: string; failed: boolean };
	if (!tail.every((c) => c.sig === first.sig && c.failed)) return null;
	return {
		key: `${first.sig}#${calls.length}`.slice(0, 200),
		count: REPEAT_LIMIT,
		text: `It tried this ${REPEAT_LIMIT} times and it failed each time. Stop it, or let it keep going?`,
	};
}
