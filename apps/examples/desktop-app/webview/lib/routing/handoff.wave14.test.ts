import { describe, expect, it } from "vitest";
import { buildHandoffPackage, renderHandoffPrompt } from "./handoff";

const KIMI = { providerId: "openrouter", modelId: "moonshotai/kimi", profileId: null } as never;
const QWEN = { providerId: "openrouter", modelId: "qwen/qwen3", profileId: null } as never;

function pkgFor(toolMessage: object) {
	return buildHandoffPackage({
		messages: [{ id: "u1", role: "user", content: "run the tests" }, toolMessage as never],
		from: KIMI,
		to: QWEN,
		reason: "manual",
		workspaceRoot: "w",
		authority: { autoApproveTools: false, mode: "act" },
	});
}

// Live command output is stored in meta.toolOutput while the command is still
// running, so output alone proves nothing about how it ended (wave 14, item 22).
const streaming = {
	id: "t1",
	role: "tool",
	content: JSON.stringify({ toolName: "run_commands", input: { command: "npm test" } }),
	meta: { toolCallId: "t1", toolName: "run_commands", toolOutput: "RUN  v4\n 12 tests so far\n" },
};

describe("wave 14, item 22: streamed output alone is not a finished command", () => {
	it("an interrupted command with partial output is 'unknown', not completed", () => {
		const pkg = pkgFor(streaming);
		expect(pkg.completedActions[0]?.status).toBe("unknown_outcome");
	});

	it("a verification with partial output and no explicit end is 'unknown', not passed", () => {
		const pkg = pkgFor(streaming);
		expect(pkg.verificationResults[0]?.outcome).toBe("unknown");
	});

	it("a command that reported its end is still completed and passed", () => {
		const pkg = pkgFor({
			...streaming,
			meta: { ...streaming.meta, hookEventName: "tool_call_end" },
		});
		expect(pkg.completedActions[0]?.status).toBe("completed");
		expect(pkg.verificationResults[0]?.outcome).toBe("passed");
	});
});

describe("wave 14, typecheck: every routing reason has handoff wording", () => {
	it("a user-selected switch never prints 'because undefined'", () => {
		const pkg = buildHandoffPackage({
			messages: [{ id: "u1", role: "user", content: "hi" } as never],
			from: KIMI,
			to: QWEN,
			reason: "user_selected" as never,
			workspaceRoot: "w",
			authority: { autoApproveTools: false, mode: "act" },
		});
		const text = renderHandoffPrompt(pkg);
		expect(text).not.toContain("undefined");
		expect(text).toMatch(/user/i);
	});
});
