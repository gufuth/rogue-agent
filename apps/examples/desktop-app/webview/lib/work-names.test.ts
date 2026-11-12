import { describe, expect, it } from "vitest";
import { splitFailedWork } from "@/components/views/chat/messages/group-messages";
import type { ChatMessage } from "@/lib/chat-schema";
import { stepPhrase, workStepNames } from "./work-names";

const tool = (id: string, toolName: string, input: unknown, result: unknown, isError = false): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		content: JSON.stringify({ toolName, input, result, isError }),
		createdAt: 1,
		meta: { toolName },
	}) as unknown as ChatMessage;

describe("work step names", () => {
	const cmd = tool("a", "run_commands", { commands: ["npx serve"] }, "ok");
	it("names a command in plain words", () => {
		expect(stepPhrase(cmd)).toBe("Started a web server");
	});
	it("skips plan tools and de-duplicates", () => {
		const plan = tool("p", "set_plan", { stages: [] }, "ok");
		expect(workStepNames([plan, cmd, cmd])).toEqual(["Started a web server"]);
	});
	it("keeps a failed step outside the folded block", () => {
		const bad = tool("b", "run_commands", { commands: ["npm test"] }, "boom", true);
		const split = splitFailedWork([{ type: "tools", messages: [cmd, bad] }]);
		expect(split.failed.map((m) => m.id)).toEqual(["b"]);
		expect(split.routine).toHaveLength(1);
	});
});
