import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { groupChatMessages, splitFailedWork } from "./group-messages";

// Wave 13, item 17: a failure counts as "retried, then worked" only when a
// later success is the same operation again. An unrelated success after a
// failure is "work continued", and the failure stays listed.

let clock = 1;
function tool(
	id: string,
	toolName: string,
	input: Record<string, unknown>,
	isError: boolean,
): ChatMessage {
	return {
		id,
		sessionId: "s",
		role: "tool",
		createdAt: clock++,
		content: JSON.stringify({
			toolName,
			input,
			result: isError ? { error: "nope" } : { ok: 1 },
			isError,
		}),
	} as ChatMessage;
}
const user = (): ChatMessage =>
	({ id: "u", sessionId: "s", role: "user", content: "go", createdAt: 0 }) as ChatMessage;

describe("splitFailedWork: retry versus unrelated success", () => {
	it("an unrelated later success does not make a failure a retry", () => {
		const items = groupChatMessages([
			user(),
			tool("bad", "edit_file", { path: "a.ts" }, true),
			tool("other", "read_files", { paths: ["b.ts"] }, false),
		]);
		const split = splitFailedWork(items);
		expect(split.recovered).toEqual([]);
		expect(split.continued.map((m) => m.id)).toEqual(["bad"]);
		expect(split.failed).toEqual([]);
	});

	it("the same tool on the same target that worked later is a retry", () => {
		const items = groupChatMessages([
			user(),
			tool("bad", "edit_file", { path: "a.ts" }, true),
			tool("good", "edit_file", { path: "a.ts" }, false),
		]);
		const split = splitFailedWork(items);
		expect(split.recovered.map((m) => m.id)).toEqual(["bad"]);
		expect(split.continued).toEqual([]);
	});

	it("the same tool on a different target is not a retry", () => {
		const items = groupChatMessages([
			user(),
			tool("bad", "edit_file", { path: "a.ts" }, true),
			tool("good", "edit_file", { path: "c.ts" }, false),
		]);
		const split = splitFailedWork(items);
		expect(split.recovered).toEqual([]);
		expect(split.continued.map((m) => m.id)).toEqual(["bad"]);
	});
});
