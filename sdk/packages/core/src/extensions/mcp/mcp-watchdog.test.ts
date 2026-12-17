import { createTool } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { InMemoryMcpManager } from "./manager";
import { createLocalMcpMetaTools } from "./tools";
import type { McpServerClient, McpToolDescriptor } from "./types";

function makeClient(opts: {
	tools?: McpToolDescriptor[];
	onCall?: (name: string) => Promise<{ content: Array<{ type: "text"; text: string }> }>;
	onConnect?: () => Promise<void>;
}): McpServerClient {
	return {
		connect: async () => {
			if (opts.onConnect) await opts.onConnect();
		},
		disconnect: async () => {},
		listTools: async () => opts.tools ?? [{ name: "get_status", description: "Read status" }],
		callTool: async ({ name }) => {
			if (opts.onCall) return opts.onCall(name);
			return { content: [{ type: "text", text: `ok:${name}` }] };
		},
	};
}

describe("InMemoryMcpManager watchdog & local meta-tools", () => {
	it("retries read-only tool calls on transport disconnect", async () => {
		let calls = 0;
		let connects = 0;
		const manager = new InMemoryMcpManager({
			healthPingIntervalMs: 0,
			restartBaseDelayMs: 5,
			clientFactory: () =>
				makeClient({
					onConnect: async () => {
						connects += 1;
					},
					onCall: async () => {
						calls += 1;
						if (calls === 1) throw new Error("Server disconnected (EPIPE)");
						return { content: [{ type: "text", text: "recovered" }] };
					},
				}),
		});
		await manager.registerServer({
			name: "srv",
			transport: { type: "stdio", command: "node" },
		});
		const res = await manager.callTool({ serverName: "srv", toolName: "get_status" });
		expect(res.content[0]).toEqual({ type: "text", text: "recovered" });
		expect(connects).toBe(2);
		await manager.dispose();
	});

	it("never retries mutating tool calls on transport disconnect", async () => {
		let calls = 0;
		const manager = new InMemoryMcpManager({
			healthPingIntervalMs: 0,
			restartBaseDelayMs: 5,
			clientFactory: () =>
				makeClient({
					onCall: async () => {
						calls += 1;
						throw new Error("Server disconnected (EPIPE)");
					},
				}),
		});
		await manager.registerServer({
			name: "srv",
			transport: { type: "stdio", command: "node" },
		});
		await expect(
			manager.callTool({ serverName: "srv", toolName: "delete_record" }),
		).rejects.toThrow(/disconnected/i);
		expect(calls).toBe(1);
		await manager.dispose();
	});

	it("detects schema drift on reconnect for read-only retry", async () => {
		let round = 0;
		const manager = new InMemoryMcpManager({
			healthPingIntervalMs: 0,
			restartBaseDelayMs: 5,
			clientFactory: () =>
				makeClient({
					tools:
						round === 0
							? [{ name: "get_status", description: "v1" }]
							: [{ name: "get_status", description: "v2 changed" }],
					onCall: async () => {
						round += 1;
						throw new Error("Server closed unexpectedly");
					},
				}),
		});
		await manager.registerServer({
			name: "srv",
			transport: { type: "stdio", command: "node" },
		});
		await manager.refreshTools("srv");
		await expect(
			manager.callTool({ serverName: "srv", toolName: "get_status" }),
		).rejects.toThrow(/schemas changed on reconnect/i);
		await manager.dispose();
	});

	it("createLocalMcpMetaTools exposes mcp_search and mcp_invoke", async () => {
		const rawTools = Array.from({ length: 10 }, (_, idx) =>
			createTool({
				name: `mcp__demo__tool_${idx}`,
				description: `Demo tool number ${idx}`,
				inputSchema: { type: "object", properties: { n: { type: "number" } } },
				execute: async (input) => `ran:${idx}:${JSON.stringify(input)}`,
			}),
		);
		const meta = createLocalMcpMetaTools(rawTools);
		expect(meta.map((t) => t.name)).toEqual(["mcp_search", "mcp_invoke"]);

		const found = await meta[0].execute({ query: "tool_7" }, {} as never);
		expect(String(found)).toContain("mcp__demo__tool_7");

		const invoked = await meta[1].execute(
			{ toolName: "mcp__demo__tool_7", arguments: { n: 42 } },
			{} as never,
		);
		expect(invoked).toBe('ran:7:{"n":42}');
	});
});
