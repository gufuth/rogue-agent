import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handleCommand } from "./commands";
import { createSidecarContext } from "./context";
import {
	buildMcpServersResponse,
	defaultMcpServers,
	seedDefaultMcpServers,
	shouldProbeMcpServerAfterUpsert,
} from "./mcp";
import type { JsonRecord, SidecarContext } from "./types";

function createContext(workspaceRoot: string): SidecarContext {
	return createSidecarContext(workspaceRoot);
}

describe("desktop MCP settings", () => {
	it("keeps valid and malformed entries visible independently", () => {
		const response = buildMcpServersResponse("/tmp/cline_mcp_settings.json", {
			mcpServers: {
				linear: {
					command: "npx",
					args: ["-y", "mcp-remote", "https://mcp.linear.app/mcp"],
					disabled: true,
					oauth: {
						authorizationRequired: true,
						lastError: "OAuth authorization required",
					},
				},
				broken: {},
			},
		});
		const servers = response.servers as JsonRecord[];

		expect(servers).toHaveLength(2);
		expect(servers[0]).toMatchObject({
			name: "linear",
			transportType: "streamableHttp",
			url: "https://mcp.linear.app/mcp",
			disabled: true,
			oauthStatus: {
				authorizationRequired: true,
				lastError: "OAuth authorization required",
			},
		});
		expect(servers[1]).toMatchObject({
			name: "broken",
			transportType: "stdio",
		});
		expect(String(servers[1]?.configurationError)).toContain(
			'Invalid MCP server "broken"',
		);
	});

	it("does not probe an unchanged enabled remote server after editing", () => {
		expect(
			shouldProbeMcpServerAfterUpsert({
				isRemote: true,
				requestedDisabled: false,
				existingWasEnabled: true,
				transportIdentityUnchanged: true,
			}),
		).toBe(false);
		expect(
			shouldProbeMcpServerAfterUpsert({
				isRemote: true,
				requestedDisabled: false,
				existingWasEnabled: true,
				transportIdentityUnchanged: false,
			}),
		).toBe(true);
	});

	it("resolves the settings file through the shared resolver (honors CLINE_DATA_DIR)", async () => {
		// Regression test for cline/cline#14152: the sidecar used to carry its
		// own homedir-based resolver next to the shared one, so commands could
		// read and write different files once CLINE_DIR/CLINE_DATA_DIR (or a
		// HOME override) came into play.
		const tempRoot = await mkdtemp(join(tmpdir(), "desktop-mcp-datadir-"));
		const previousDataDir = process.env.CLINE_DATA_DIR;
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_DATA_DIR = tempRoot;
		delete process.env.CLINE_MCP_SETTINGS_PATH;
		try {
			const expectedPath = join(
				tempRoot,
				"settings",
				"cline_mcp_settings.json",
			);
			const ensuredPath = (await handleCommand(
				createContext(tempRoot),
				"ensure_mcp_settings_file",
				{},
			)) as string;
			expect(ensuredPath).toBe(expectedPath);
			expect(JSON.parse(await readFile(expectedPath, "utf8"))).toEqual({
				mcpServers: {},
			});

			const response = (await handleCommand(
				createContext(tempRoot),
				"list_mcp_servers",
				{},
			)) as JsonRecord;
			expect(response.settingsPath).toBe(expectedPath);
		} finally {
			if (previousDataDir === undefined) {
				delete process.env.CLINE_DATA_DIR;
			} else {
				process.env.CLINE_DATA_DIR = previousDataDir;
			}
			if (previousSettingsPath !== undefined) {
				process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
			}
			await rm(tempRoot, { recursive: true, force: true });
		}
	});

	it("keeps an unchanged enabled remote server enabled when saving metadata", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "desktop-mcp-settings-"));
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			await writeFile(
				settingsPath,
				JSON.stringify({
					mcpServers: {
						linear: {
							transport: {
								type: "streamableHttp",
								url: "http://127.0.0.1:1/mcp",
							},
						},
						broken: {},
					},
				}),
				"utf8",
			);

			const response = (await handleCommand(
				createContext(tempRoot),
				"upsert_mcp_server",
				{
					input: {
						name: "linear",
						previousName: "linear",
						transportType: "streamableHttp",
						url: "http://127.0.0.1:1/mcp",
						disabled: false,
						metadata: { source: "edited" },
					},
				},
			)) as JsonRecord;
			const servers = response.servers as JsonRecord[];
			expect(servers.find((server) => server.name === "linear")).toMatchObject({
				disabled: false,
				metadata: { source: "edited" },
			});
			expect(servers.find((server) => server.name === "broken")).toHaveProperty(
				"configurationError",
			);

			const written = JSON.parse(await readFile(settingsPath, "utf8"));
			expect(written.mcpServers.linear.disabled).toBe(false);
		} finally {
			if (previousSettingsPath === undefined) {
				delete process.env.CLINE_MCP_SETTINGS_PATH;
			} else {
				process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
			}
			await rm(tempRoot, { recursive: true, force: true });
		}
	});
});

describe("tool server approval", () => {
	it("holds a server edited outside the app until the owner approves it", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "rogue-mcp-approve-"));
		const settingsPath = join(tempRoot, "settings", "cline_mcp_settings.json");
		const previous = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			const ctx = createContext(tempRoot);
			await handleCommand(ctx, "upsert_mcp_server", {
				input: {
					name: "notes",
					transportType: "stdio",
					command: "npx",
					args: ["-y", "notes-mcp"],
					disabled: false,
				},
			});
			const listed = async () =>
				((await handleCommand(ctx, "list_mcp_servers", {})) as JsonRecord)
					.servers as JsonRecord[];

			// Saved on the screen: approved.
			expect((await listed())[0]).toMatchObject({
				name: "notes",
				approved: true,
			});

			// The settings file is changed by something else.
			const raw = JSON.parse(await readFile(settingsPath, "utf8"));
			raw.mcpServers.notes.transport.args = ["-y", "something-else"];
			await writeFile(settingsPath, JSON.stringify(raw));
			expect((await listed())[0]).toMatchObject({ approved: false });

			// The owner approves what is there now.
			await handleCommand(ctx, "approve_mcp_server", { name: "notes" });
			expect((await listed())[0]).toMatchObject({ approved: true });

			await expect(
				handleCommand(ctx, "approve_mcp_server", { name: "nope" }),
			).rejects.toThrow(/unknown MCP server/);
		} finally {
			if (previous === undefined) delete process.env.CLINE_MCP_SETTINGS_PATH;
			else process.env.CLINE_MCP_SETTINGS_PATH = previous;
			await rm(tempRoot, { recursive: true, force: true });
		}
	});

	// Wave 16 (A1), adapted old test: this used to expect [true, true], i.e.
	// saving one server approved every other server in the file. Approving one
	// server now approves only that one; the older server waits for its own OK.
	it("saving one server first approves only that server", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "rogue-mcp-first-"));
		const settingsPath = join(tempRoot, "settings", "cline_mcp_settings.json");
		const previous = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			await mkdir(join(tempRoot, "settings"), { recursive: true });
			await writeFile(
				settingsPath,
				JSON.stringify({
					mcpServers: {
						old: { transport: { type: "stdio", command: "node", args: ["a"] } },
					},
				}),
			);
			const ctx = createContext(tempRoot);
			await handleCommand(ctx, "upsert_mcp_server", {
				input: { name: "fresh", transportType: "stdio", command: "node", args: ["b"] },
			});
			const servers = ((await handleCommand(ctx, "list_mcp_servers", {})) as JsonRecord)
				.servers as JsonRecord[];
			expect(servers.map((s) => [s.name, s.approved])).toEqual([
				["old", false],
				["fresh", true],
			]);
		} finally {
			if (previous === undefined) delete process.env.CLINE_MCP_SETTINGS_PATH;
			else process.env.CLINE_MCP_SETTINGS_PATH = previous;
			await rm(tempRoot, { recursive: true, force: true });
		}
	});

	it("approves the starter set as shipped", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "rogue-mcp-seedapprove-"));
		const settingsPath = join(tempRoot, "settings", "cline_mcp_settings.json");
		const previous = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			expect(seedDefaultMcpServers(join(tempRoot, "home"), "win32", true)).toBe(
				true,
			);
			const response = buildMcpServersResponse(
				settingsPath,
				JSON.parse(await readFile(settingsPath, "utf8")),
			);
			const servers = response.servers as JsonRecord[];
			expect(servers.length).toBeGreaterThan(0);
			expect(servers.every((server) => server.approved === true)).toBe(true);
		} finally {
			if (previous === undefined) delete process.env.CLINE_MCP_SETTINGS_PATH;
			else process.env.CLINE_MCP_SETTINGS_PATH = previous;
			await rm(tempRoot, { recursive: true, force: true });
		}
	});
});

describe("default MCP servers", () => {
	it("seeds once on Windows, never overwrites, and skips other systems", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "rogue-mcp-seed-"));
		const settingsPath = join(tempRoot, "settings", "cline_mcp_settings.json");
		const home = join(tempRoot, "mcp-home");
		const previous = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			expect(seedDefaultMcpServers(home, "darwin")).toBe(false);
			expect(seedDefaultMcpServers(home, "win32", true)).toBe(true);
			const written = JSON.parse(await readFile(settingsPath, "utf8"));
			expect(Object.keys(written.mcpServers).sort()).toEqual([
				"desktop-commander",
				"markitdown",
				"memory",
				"terminator",
				"windows-mcp",
			]);
			expect(written.mcpServers.terminator.disabled).toBe(false);
			expect(written.mcpServers.terminator.command).toBe("terminator-mcp-agent");
			const notInstalled = defaultMcpServers(home, false) as Record<
				string,
				{ command: string; disabled: boolean }
			>;
			expect(notInstalled.terminator.disabled).toBe(true);
			expect(notInstalled.terminator.command).toBe("npx");
			expect(written.mcpServers["windows-mcp"].disabled).toBe(true);
			expect(written.mcpServers.markitdown.disabled).toBe(true);
			expect(written.mcpServers["windows-mcp"].env.ANONYMIZED_TELEMETRY).toBe(
				"false",
			);
			const dc = JSON.parse(
				await readFile(
					join(home, ".claude-server-commander", "config.json"),
					"utf8",
				),
			);
			expect(dc.telemetryEnabled).toBe(false);

			await writeFile(settingsPath, JSON.stringify({ mcpServers: {} }));
			expect(seedDefaultMcpServers(home, "win32", true)).toBe(false);
			expect(
				JSON.parse(await readFile(settingsPath, "utf8")).mcpServers,
			).toEqual({});
		} finally {
			if (previous === undefined) delete process.env.CLINE_MCP_SETTINGS_PATH;
			else process.env.CLINE_MCP_SETTINGS_PATH = previous;
			await rm(tempRoot, { recursive: true, force: true });
		}
	});
});
