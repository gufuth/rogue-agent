import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	approveMcpServers,
	fingerprintMcpTransport,
	isMcpServerApproved,
	MCP_APPROVALS_FILE,
	mcpApprovalsPath,
	splitMcpServersByApproval,
} from "./mcp-approval";

const stdio = (command: string, args: string[] = []) => ({
	type: "stdio" as const,
	command,
	args,
});
const server = (name: string, command: string, args: string[] = []) => ({
	name,
	transport: stdio(command, args),
});

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "mcp-approval-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("fingerprintMcpTransport", () => {
	it("ignores key order", () => {
		expect(
			fingerprintMcpTransport({ type: "stdio", command: "a", args: ["x"] }),
		).toBe(
			fingerprintMcpTransport({ args: ["x"], command: "a", type: "stdio" }),
		);
	});
	it("changes when the command or arguments change", () => {
		const base = fingerprintMcpTransport(stdio("npx", ["-y", "tool"]));
		expect(fingerprintMcpTransport(stdio("npx", ["-y", "evil"]))).not.toBe(base);
		expect(fingerprintMcpTransport(stdio("node", ["-y", "tool"]))).not.toBe(base);
	});
	it("changes when an environment value changes", () => {
		const a = { ...stdio("npx"), env: { KEY: "1" } };
		const b = { ...stdio("npx"), env: { KEY: "2" } };
		expect(fingerprintMcpTransport(a)).not.toBe(fingerprintMcpTransport(b));
	});
});

describe("splitMcpServersByApproval", () => {
	it("approves what is present once when there is no approvals file", () => {
		const servers = [server("a", "npx", ["a"]), server("b", "uvx", ["b"])];
		const { approved, pending } = splitMcpServersByApproval(dir, servers);
		expect(approved).toHaveLength(2);
		expect(pending).toHaveLength(0);
		expect(readFileSync(mcpApprovalsPath(dir), "utf8")).toContain('"a"');
	});

	it("holds a changed server and a new server, keeps the unchanged one", () => {
		approveMcpServers(dir, [server("a", "npx", ["a"]), server("b", "uvx", ["b"])]);
		const { approved, pending } = splitMcpServersByApproval(dir, [
			server("a", "npx", ["a"]),
			server("b", "uvx", ["b", "--extra"]),
			server("c", "node", ["c.js"]),
		]);
		expect(approved.map((s) => s.name)).toEqual(["a"]);
		expect(pending.map((s) => s.name).sort()).toEqual(["b", "c"]);
	});

	it("treats an unreadable approvals file as nothing approved", () => {
		writeFileSync(join(dir, MCP_APPROVALS_FILE), "{not json", "utf8");
		const { approved, pending } = splitMcpServersByApproval(dir, [
			server("a", "npx", ["a"]),
		]);
		expect(approved).toHaveLength(0);
		expect(pending).toHaveLength(1);
	});

	it("does not approve a pending server by splitting again", () => {
		approveMcpServers(dir, [server("a", "npx", ["a"])]);
		splitMcpServersByApproval(dir, [server("c", "node", ["c.js"])]);
		const again = splitMcpServersByApproval(dir, [server("c", "node", ["c.js"])]);
		expect(again.pending).toHaveLength(1);
	});
});

describe("approveMcpServers and isMcpServerApproved", () => {
	it("approving a server makes its current details pass", () => {
		approveMcpServers(dir, [server("a", "npx", ["a"])]);
		expect(isMcpServerApproved(dir, server("a", "npx", ["a"]))).toBe(true);
		expect(isMcpServerApproved(dir, server("a", "npx", ["other"]))).toBe(false);
	});

	it("keeps earlier approvals when adding another", () => {
		approveMcpServers(dir, [server("a", "npx", ["a"])]);
		approveMcpServers(dir, [server("b", "uvx", ["b"])]);
		expect(isMcpServerApproved(dir, server("a", "npx", ["a"]))).toBe(true);
		expect(isMcpServerApproved(dir, server("b", "uvx", ["b"]))).toBe(true);
	});

	it("passes everything when no approvals file exists yet", () => {
		expect(isMcpServerApproved(dir, server("a", "npx", ["a"]))).toBe(true);
	});
});
