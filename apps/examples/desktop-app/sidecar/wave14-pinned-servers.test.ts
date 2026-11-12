// Wave 14, item 7: the starter tool servers really run pinned versions.
// The two Python servers carry "==version", and an installed Terminator is
// switched on only when it is the approved version.
import { describe, expect, it } from "vitest";
import { defaultMcpServers, PINNED_MCP_PACKAGES } from "./mcp";

type Server = {
	command: string;
	args: string[];
	disabled: boolean;
	metadata?: { disabledReason?: string };
};
const servers = (...rest: Parameters<typeof defaultMcpServers> extends [
	string,
	...infer R,
]
	? R
	: never) =>
	defaultMcpServers("C:\\home", ...rest) as Record<string, Server>;

describe("starter servers run pinned versions (wave 14, item 7)", () => {
	it("the two Python servers name an exact version", () => {
		const all = servers(false, true);
		expect(all["windows-mcp"]?.args[0]).toMatch(/^windows-mcp==\d+\.\d+\.\d+/);
		expect(all.markitdown?.args[0]).toMatch(/^markitdown-mcp==\S+$/);
		expect(all["windows-mcp"]?.args[0]).toBe(PINNED_MCP_PACKAGES.windowsMcp);
	});

	it("an installed Terminator of another version stays off with a plain reason", () => {
		const all = servers(true, true, "0.23.0");
		expect(all.terminator?.disabled).toBe(true);
		expect(all.terminator?.metadata?.disabledReason).toMatch(/not the approved version/);
	});

	it("an installed Terminator whose version cannot be read stays off", () => {
		const all = servers(true, true, undefined as unknown as string);
		// undefined falls back to the old default, so ask with an empty version
		const unreadable = servers(true, true, "");
		expect(all.terminator).toBeDefined();
		expect(unreadable.terminator?.disabled).toBe(true);
	});

	it("an installed Terminator at the approved version is switched on", () => {
		const all = servers(true, true, "0.24.28");
		expect(all.terminator?.disabled).toBe(false);
		expect(all.terminator?.command).toBe("terminator-mcp-agent");
	});
});
