import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDefaultMcpHome, seedDefaultMcpServers } from "./mcp";

describe("mcp-home isolation", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		for (const dir of tempDirs) {
			rmSync(dir, { recursive: true, force: true });
		}
		tempDirs.length = 0;
	});

	it("prefers ROGUE_AGENT_HOME over LOCALAPPDATA", () => {
		const resolved = resolveDefaultMcpHome({
			ROGUE_AGENT_HOME: "C:\\Temp\\rogue-smoke",
			LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local",
		});
		expect(resolved).toBe(join("C:\\Temp\\rogue-smoke", "mcp-home"));
	});

	it("falls back to LOCALAPPDATA\\RogueAgent\\mcp-home when ROGUE_AGENT_HOME is unset", () => {
		const resolved = resolveDefaultMcpHome({
			LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local",
		});
		expect(resolved).toBe(
			join("C:\\Users\\test\\AppData\\Local", "RogueAgent", "mcp-home"),
		);
	});

	it("seeds Desktop Commander config inside isolated mcpHome when ROGUE_AGENT_HOME is used", () => {
		const sandbox = mkdtempSync(join(tmpdir(), "rogue-mcp-iso-"));
		tempDirs.push(sandbox);
		const prevHome = process.env.ROGUE_AGENT_HOME;
		const prevClineDir = process.env.CLINE_DIR;
		const prevMcpPath = process.env.CLINE_MCP_SETTINGS_PATH;
		try {
			process.env.ROGUE_AGENT_HOME = sandbox;
			process.env.CLINE_DIR = join(sandbox, "cline");
			process.env.CLINE_MCP_SETTINGS_PATH = join(
				sandbox,
				"cline",
				"data",
				"settings",
				"cline_mcp_settings.json",
			);
			const seeded = seedDefaultMcpServers(
				resolveDefaultMcpHome(process.env),
				"win32",
				false,
				false,
			);
			expect(seeded).toBe(true);
			expect(
				existsSync(
					join(sandbox, "mcp-home", ".claude-server-commander", "config.json"),
				),
			).toBe(true);
		} finally {
			if (prevHome === undefined) delete process.env.ROGUE_AGENT_HOME;
			else process.env.ROGUE_AGENT_HOME = prevHome;
			if (prevClineDir === undefined) delete process.env.CLINE_DIR;
			else process.env.CLINE_DIR = prevClineDir;
			if (prevMcpPath === undefined) delete process.env.CLINE_MCP_SETTINGS_PATH;
			else process.env.CLINE_MCP_SETTINGS_PATH = prevMcpPath;
		}
	});
});
