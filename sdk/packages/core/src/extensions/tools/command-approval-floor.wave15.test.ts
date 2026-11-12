import { afterEach, describe, expect, it } from "vitest";
import { createCommandApprovalFloorExtension } from "./command-approval-floor";

/** Wave 15, item 3 (A1): the access change reaches chats that are already running. Red first. */

const saved = process.env.ROGUE_ACCESS_MODE;
afterEach(() => {
	if (saved === undefined) delete process.env.ROGUE_ACCESS_MODE;
	else process.env.ROGUE_ACCESS_MODE = saved;
});

function ask(toolName: string) {
	const ext = createCommandApprovalFloorExtension({ cwd: "/w" });
	const hook = (ext.hooks as { beforeTool: (c: unknown) => unknown }).beforeTool;
	return hook({
		tool: { name: toolName },
		toolCall: { toolCallId: "c", toolName },
		input: { command: "echo hi" },
		snapshot: {},
	}) as { policy?: { autoApprove?: boolean } } | undefined;
}

describe("wave 15: guarded mode is checked at each call, not only when the chat starts", () => {
	it("a chat started in full access starts asking for command-capable MCP tools once access is switched to guarded", () => {
		process.env.ROGUE_ACCESS_MODE = "full";
		expect(ask("desktop-commander__start_process")?.policy).toBeUndefined();
		process.env.ROGUE_ACCESS_MODE = "guarded";
		expect(ask("desktop-commander__start_process")?.policy?.autoApprove).toBe(false);
		expect(ask("windows-mcp__Shell")?.policy?.autoApprove).toBe(false);
		expect(ask("terminator__run_command")?.policy?.autoApprove).toBe(false);
	});

	it("switching back to full stops the asking", () => {
		process.env.ROGUE_ACCESS_MODE = "guarded";
		expect(ask("desktop-commander__write_file")?.policy?.autoApprove).toBe(false);
		process.env.ROGUE_ACCESS_MODE = "full";
		expect(ask("desktop-commander__write_file")?.policy).toBeUndefined();
	});

	it("tools that are not command-capable are left alone in guarded mode", () => {
		process.env.ROGUE_ACCESS_MODE = "guarded";
		expect(ask("desktop-commander__read_file")?.policy).toBeUndefined();
	});
});
