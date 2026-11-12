import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { createSessionCostTotal } from "./session-cost-total";

/** Wave 15, item 8 (B4): the cost total does not shrink past 800 messages. */

const msg = (i: number, cost: number, sessionId = "s1"): ChatMessage =>
	({
		id: `m${i}`,
		sessionId,
		role: "assistant",
		content: "x",
		createdAt: i,
		meta: { totalCost: cost, estimatedCost: cost / 2 },
	}) as unknown as ChatMessage;

describe("wave 15: session cost is a running total, not the sum of the window", () => {
	it("keeps counting messages that fall out of the 800-message window", () => {
		const total = createSessionCostTotal();
		const all = Array.from({ length: 801 }, (_, i) => msg(i, 0.01));
		const window = all.slice(-800);
		// The first window is the whole chat so far (800 messages).
		const first = total.observe("s1", all.slice(0, 800));
		expect(first?.totalCostUsd).toBeCloseTo(8.0, 6);
		// One more message arrives and the oldest drops out of the window.
		const next = total.observe("s1", window);
		expect(next?.totalCostUsd).toBeCloseTo(8.01, 6);
		expect(next?.estimatedCostUsd).toBeCloseTo(4.005, 6);
	});

	it("never goes down when the window shrinks", () => {
		const total = createSessionCostTotal();
		total.observe("s1", [msg(1, 1), msg(2, 2)]);
		const after = total.observe("s1", [msg(2, 2)]);
		expect(after?.totalCostUsd).toBe(3);
	});

	it("starts again from zero for another chat", () => {
		const total = createSessionCostTotal();
		total.observe("s1", [msg(1, 5)]);
		expect(total.observe("s2", [msg(9, 1, "s2")])?.totalCostUsd).toBe(1);
	});
});
