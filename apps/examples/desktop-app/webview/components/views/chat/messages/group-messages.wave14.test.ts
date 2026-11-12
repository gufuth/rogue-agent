import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { HANDOFF_PROMPT_PREFIX, RETRY_CONTINUATION_PROMPT } from "@/lib/routing/handoff";
import { buildUserRunCountMap } from "./group-messages";

const user = (id: string, content: string): ChatMessage =>
	({ id, sessionId: "s", role: "user", content, createdAt: 1 }) as ChatMessage;

describe("wave 14, item 30: run counts skip app notes that have no run metadata", () => {
	it("a retry note and a handoff note do not shift the number of the next real message", () => {
		const first = user("u1", "Fix the build");
		const retry = user("r1", RETRY_CONTINUATION_PROMPT);
		const handoff = user("h1", `${HANDOFF_PROMPT_PREFIX}model a.`);
		const second = user("u2", "Now the tests");
		const counts = buildUserRunCountMap([first, retry, handoff, second]);
		expect(counts.get(first)).toBe(1);
		expect(counts.has(retry)).toBe(false);
		expect(counts.has(handoff)).toBe(false);
		expect(counts.get(second)).toBe(2);
	});
});
