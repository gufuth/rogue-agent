// Wave 14, item 9: in guarded mode the tools that run commands or change files
// through the Desktop Commander and Windows servers ask first, so guarded mode
// cannot be walked around through them.
import { afterEach, describe, expect, it } from "vitest";
import { resolveToolPolicies } from "./chat-session";

const saved = process.env.ROGUE_ACCESS_MODE;
afterEach(() => {
	if (saved === undefined) delete process.env.ROGUE_ACCESS_MODE;
	else process.env.ROGUE_ACCESS_MODE = saved;
});

describe("wave 14: guarded mode and command-capable MCP tools", () => {
	it("guarded: the command and file tools of the default servers ask first", () => {
		process.env.ROGUE_ACCESS_MODE = "guarded";
		const policies = resolveToolPolicies({}) as Record<
			string,
			{ autoApprove: boolean }
		>;
		for (const name of [
			"desktop-commander__start_process",
			"desktop-commander__interact_with_process",
			"desktop-commander__write_file",
			"desktop-commander__edit_block",
			"desktop-commander__move_file",
			"windows-mcp__Shell",
			"terminator__run_command",
		]) {
			expect(policies[name]?.autoApprove, name).toBe(false);
		}
	});

	it("guarded: still asks when the owner switched approvals off globally", () => {
		process.env.ROGUE_ACCESS_MODE = "guarded";
		const policies = resolveToolPolicies({ autoApproveTools: true }) as Record<
			string,
			{ autoApprove: boolean }
		>;
		expect(policies["*"].autoApprove).toBe(true);
		expect(policies["desktop-commander__start_process"].autoApprove).toBe(
			false,
		);
	});

	it("full: nothing extra is gated", () => {
		process.env.ROGUE_ACCESS_MODE = "full";
		const policies = resolveToolPolicies({}) as Record<string, unknown>;
		expect(policies["desktop-commander__start_process"]).toBeUndefined();
	});
});
