// Wave 14, item 5: Stop must reach the MCP server. Aborting a call sends the
// protocol's cancel message at once, and closing the server ends everything
// it started, not only the process we launched.
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDefaultMcpServerClientFactory } from "./client";
import type { McpServerRegistration } from "./types";

let root: string;
const SERVER = `
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const log = process.env.CANCEL_LOG;
const grandchild = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
fs.writeFileSync(process.env.GRANDCHILD_PID_FILE, String(grandchild.pid));
// Ignores the end of its input so only a hard stop ends it.
process.stdin.on("end", () => {});
setInterval(() => {}, 1000);
let buffer = "";
process.stdin.on("data", (chunk) => {
	buffer += chunk.toString("utf8");
	let idx;
	while ((idx = buffer.indexOf("\\n")) >= 0) {
		const line = buffer.slice(0, idx).trim();
		buffer = buffer.slice(idx + 1);
		if (!line) continue;
		const msg = JSON.parse(line);
		fs.appendFileSync(log, msg.method + "\\n");
		if (msg.method === "initialize") {
			process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "f", version: "0" } } }) + "\\n");
		}
		// tools/call is never answered.
	}
});
`;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "mcp-cancel-"));
	writeFileSync(join(root, "server.js"), SERVER);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function registration(log: string, pid: string): McpServerRegistration {
	return {
		name: "cancel-server",
		transport: {
			type: "stdio",
			command:
				process.platform === "win32" ? `"${process.execPath}"` : process.execPath,
			args: [join(root, "server.js")],
			env: { CANCEL_LOG: log, GRANDCHILD_PID_FILE: pid },
		},
		timeoutSeconds: 30,
	};
}

async function waitFor(predicate: () => boolean, ms = 5000) {
	const end = Date.now() + ms;
	while (!predicate()) {
		if (Date.now() > end) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 25));
	}
}

function running(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

describe("wave 14: Stop reaches the MCP server", () => {
	it("aborting a call sends the cancel message to the server", async () => {
		const log = join(root, "a.log");
		const pid = join(root, "a.pid");
		const client = await createDefaultMcpServerClientFactory()(
			registration(log, pid),
		);
		const controller = new AbortController();
		try {
			await client.connect();
			const call = client.callTool({
				name: "slow",
				context: { agentId: "a", iteration: 1, signal: controller.signal },
			});
			await waitFor(
				() => existsSync(log) && readFileSync(log, "utf8").includes("tools/call"),
			);
			controller.abort();
			await expect(call).rejects.toMatchObject({ name: "AbortError" });
			await waitFor(() =>
				readFileSync(log, "utf8").includes("notifications/cancelled"),
			);
		} finally {
			await client.disconnect().catch(() => {});
		}
	}, 30_000);

	it("dispatches notifications/progress for active calls via emitUpdate", async () => {
		const script = join(root, "progress-mcp.mjs");
		writeFileSync(
			script,
			[
				'import { createInterface } from "node:readline";',
				'const rl = createInterface({ input: process.stdin });',
				'rl.on("line", (line) => {',
				'  if (!line.trim()) return;',
				'  const msg = JSON.parse(line);',
				'  if (msg.method === "initialize") {',
				'    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "p", version: "1" } } }) + "\\n");',
				'  } else if (msg.method === "tools/call") {',
				'    const token = msg.params?._meta?.progressToken;',
				'    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: 2, total: 5, message: "Indexing" } }) + "\\n");',
				'    setTimeout(() => {',
				'      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ok" }] } }) + "\\n");',
				'      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: 99, total: 5, message: "Late" } }) + "\\n");',
				'    }, 30);',
				'  }',
				'});',
			].join("\n"),
			"utf8",
		);
		const client = await createDefaultMcpServerClientFactory()({
			name: "progress-srv",
			transport: { type: "stdio", command: process.execPath, args: [script] },
		} as unknown as McpServerRegistration);
		const updates: unknown[] = [];
		try {
			await client.connect();
			const res = await client.callTool({
				name: "index",
				context: {
					agentId: "a",
					iteration: 1,
					emitUpdate: (u) => updates.push(u),
				},
			});
			expect(res).toMatchObject({ content: [{ type: "text", text: "ok" }] });
			await new Promise((r) => setTimeout(r, 40));
			expect(updates).toEqual([
				{ mcpProgress: { progress: 2, total: 5, message: "Indexing" } },
			]);
		} finally {
			await client.disconnect().catch(() => {});
		}
	}, 30_000);

	it("closing the server ends what it started too", async () => {
		const log = join(root, "b.log");
		const pid = join(root, "b.pid");
		const client = await createDefaultMcpServerClientFactory()(
			registration(log, pid),
		);
		await client.connect();
		await waitFor(() => existsSync(pid) && readFileSync(pid, "utf8") !== "");
		const grandchild = Number(readFileSync(pid, "utf8"));
		expect(running(grandchild)).toBe(true);
		await client.disconnect();
		await waitFor(() => !running(grandchild), 5000);
		expect(running(grandchild)).toBe(false);
	}, 30_000);
});
