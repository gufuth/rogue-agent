// Wave 11, item 6: the starter tool servers are pinned to exact versions and
// are only switched on when Node (npx) is found. Without Node they are saved
// switched off with the plain reason "needs Node", and nothing else breaks.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildMcpServersResponse,
	defaultMcpServers,
	seedDefaultMcpServers,
} from "./mcp";

type Server = {
	command: string;
	args: string[];
	disabled: boolean;
	metadata?: { disabledReason?: string };
};

const servers = (nodeFound: boolean, terminator = false) =>
	defaultMcpServers("C:\\home", terminator, nodeFound) as Record<string, Server>;

describe("wave 11, item 6: pinned default tools", () => {
	it("never asks npx for @latest or an unversioned package", () => {
		for (const [name, server] of Object.entries(servers(true))) {
			if (server.command !== "npx") continue;
			const packages = server.args.filter((arg) => !arg.startsWith("-"));
			expect(packages.length, name).toBe(1);
			expect(packages[0], name).not.toMatch(/@latest$/);
			expect(packages[0], name).toMatch(/.@\d+\.\d+\.\d+$/);
		}
	});

	it("also pins the not-installed terminator fallback", () => {
		const terminator = servers(true, false).terminator;
		expect(terminator.command).toBe("npx");
		expect(terminator.args.join(" ")).not.toContain("@latest");
		expect(terminator.args.join(" ")).toMatch(/terminator-mcp-agent@\d+\.\d+\.\d+/);
	});

	it("keeps redundant npx starter servers off by default when Node is found, without a missing-Node warning", () => {
		const found = servers(true);
		expect(found["desktop-commander"].disabled).toBe(true);
		expect(found.memory.disabled).toBe(true);
		expect(found["desktop-commander"].metadata?.disabledReason).toBeUndefined();
		expect(found.memory.metadata?.disabledReason).toBeUndefined();
	});

	it("saves the npx servers switched off, with the reason, when Node is missing", () => {
		const missing = servers(false);
		for (const name of ["desktop-commander", "memory", "terminator"]) {
			expect(missing[name].disabled, name).toBe(true);
			expect(missing[name].metadata?.disabledReason, name).toBe("needs Node");
		}
	});

	it("keeps a globally installed terminator on without Node", () => {
		const missing = servers(false, true);
		expect(missing.terminator.command).toBe("terminator-mcp-agent");
		expect(missing.terminator.disabled).toBe(false);
	});

	it("seeds without throwing when Node is missing, and the screen shows the reason", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "rogue-mcp-nonode-"));
		const settingsPath = join(tempRoot, "settings", "cline_mcp_settings.json");
		const previous = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			expect(
				seedDefaultMcpServers(join(tempRoot, "home"), "win32", false, false),
			).toBe(true);
			const written = JSON.parse(await readFile(settingsPath, "utf8"));
			expect(written.mcpServers.memory.disabled).toBe(true);
			const response = buildMcpServersResponse(settingsPath, written);
			const memory = (response.servers as Array<Record<string, unknown>>).find(
				(s) => s.name === "memory",
			);
			expect(memory?.disabled).toBe(true);
			expect(memory?.disabledReason).toBe("needs Node");
		} finally {
			if (previous === undefined) delete process.env.CLINE_MCP_SETTINGS_PATH;
			else process.env.CLINE_MCP_SETTINGS_PATH = previous;
			await rm(tempRoot, { recursive: true, force: true });
		}
	});
});
