import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { detectRepeat } from "./may-be-stuck";

const user: ChatMessage = { id: "u", sessionId: "s", role: "user", content: "go", createdAt: 1 } as ChatMessage;
const tool = (id: string, input: unknown, isError: boolean): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: 2,
		content: JSON.stringify({ toolName: "run_commands", input, result: "boom", isError }),
	}) as ChatMessage;

describe("detectRepeat", () => {
	it("warns after the same failing step three times", () => {
		const m = [user, tool("a", { c: "x" }, true), tool("b", { c: "x" }, true), tool("c", { c: "x" }, true)];
		const w = detectRepeat(m);
		expect(w?.count).toBe(3);
		expect(w?.text).toContain("Stop it, or let it keep going?");
	});
	it("stays quiet for two tries, different steps, or successes", () => {
		expect(detectRepeat([user, tool("a", { c: "x" }, true), tool("b", { c: "x" }, true)])).toBeNull();
		expect(detectRepeat([user, tool("a", { c: "x" }, true), tool("b", { c: "y" }, true), tool("c", { c: "x" }, true)])).toBeNull();
		expect(detectRepeat([user, tool("a", { c: "x" }, false), tool("b", { c: "x" }, false), tool("c", { c: "x" }, false)])).toBeNull();
	});
	it("only looks at the current run", () => {
		const old = [user, tool("a", { c: "x" }, true), tool("b", { c: "x" }, true), tool("c", { c: "x" }, true)];
		const next = [...old, { ...user, id: "u2", createdAt: 9 } as ChatMessage];
		expect(detectRepeat(next)).toBeNull();
	});
});
