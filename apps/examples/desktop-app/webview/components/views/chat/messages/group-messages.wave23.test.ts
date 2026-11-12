import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { groupChatMessages, splitFailedWork } from "./group-messages";

// Wave 23, item 1: the "Remembered: ... Undo" row must sit in the main
// transcript, not inside the closed "Worked for" block.

let clock = 1;
function tool(id: string, toolName: string, input: Record<string, unknown>, result: unknown): ChatMessage {
	return {
		id,
		sessionId: "s",
		role: "tool",
		createdAt: clock++,
		content: JSON.stringify({ toolName, input, result, isError: false }),
	} as ChatMessage;
}
const user = (): ChatMessage =>
	({ id: "u", sessionId: "s", role: "user", content: "go", createdAt: 0 }) as ChatMessage;

describe("splitFailedWork keeps memory rows out of the closed block (wave 23)", () => {
	it("a remember step is shown, other steps stay in the block", () => {
		const items = groupChatMessages([
			user(),
			tool("r", "read_files", { paths: ["a.ts"] }, { ok: 1 }),
			tool("m", "remember", { action: "add", text: "Likes tea" }, "Remembered: Likes tea [abc]"),
		]);
		const split = splitFailedWork(items);
		expect(split.shown.map((m) => m.id)).toEqual(["m"]);
		const inBlock = split.routine.flatMap((r) => (r.type === "tools" ? r.messages.map((m) => m.id) : []));
		expect(inBlock).toEqual(["r"]);
	});

	it("a run with only a remember step leaves the block empty", () => {
		const items = groupChatMessages([
			user(),
			tool("m", "remember", { action: "add", text: "Likes tea" }, "Remembered: Likes tea [abc]"),
		]);
		const split = splitFailedWork(items);
		expect(split.shown.map((m) => m.id)).toEqual(["m"]);
		expect(split.routine.flatMap((r) => (r.type === "tools" ? r.messages : []))).toEqual([]);
	});
});
