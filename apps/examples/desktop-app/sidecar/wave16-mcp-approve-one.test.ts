// Wave 16, A1: approving one server never approves the others, even when the
// approvals file does not exist yet. Red first.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	isMcpServerApproved,
	parseMcpServerRegistration,
} from "@cline/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approveMcpServer, recordMcpApproval } from "./mcp";

let dir: string;
let settings: string;
const saved = process.env.CLINE_MCP_SETTINGS_PATH;
const servers = {
	alpha: { command: "node", args: ["a.js"] },
	beta: { command: "node", args: ["b.js"] },
};

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "rogue-mcp-"));
	settings = join(dir, "settings", "cline_mcp_settings.json");
	mkdirSync(dirname(settings), { recursive: true });
	writeFileSync(settings, JSON.stringify({ mcpServers: servers }));
	process.env.CLINE_MCP_SETTINGS_PATH = settings;
});
afterEach(() => {
	if (saved === undefined) delete process.env.CLINE_MCP_SETTINGS_PATH;
	else process.env.CLINE_MCP_SETTINGS_PATH = saved;
	rmSync(dir, { recursive: true, force: true });
});

const approved = (name: keyof typeof servers) =>
	isMcpServerApproved(
		dirname(settings),
		parseMcpServerRegistration(name, servers[name]),
	);

describe("wave 16: approving one MCP server approves only that one", () => {
	it("approve with no approvals file leaves the other server waiting", () => {
		approveMcpServer("alpha");
		expect(approved("alpha")).toBe(true);
		expect(approved("beta")).toBe(false);
	});
	it("recording an owner edit with no approvals file does the same", () => {
		recordMcpApproval("beta");
		expect(approved("beta")).toBe(true);
		expect(approved("alpha")).toBe(false);
	});
});
