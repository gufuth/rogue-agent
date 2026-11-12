// Wave 14, item 39: a disabled MCP server is disconnected and no longer lists
// tools, whether it was switched off directly or through a changed registration.
import { describe, expect, it, vi } from "vitest";
import { InMemoryMcpManager } from "./manager";
import type { McpServerClient } from "./types";

function client(): McpServerClient {
	return {
		connect: vi.fn(async () => {}),
		disconnect: vi.fn(async () => {}),
		listTools: vi.fn(async () => [
			{ name: "run", inputSchema: { type: "object", properties: {} } },
		]),
		callTool: vi.fn(async () => ({ ok: true })),
	} as never;
}
const reg = {
	name: "srv",
	transport: { type: "streamableHttp", url: "https://mcp.example.test" },
} as never;

describe("wave 14: disabled MCP servers", () => {
	it("switching a server off clears its cached tools", async () => {
		const c = client();
		const manager = new InMemoryMcpManager({ clientFactory: async () => c });
		await manager.registerServer(reg);
		expect(await manager.listTools("srv")).toHaveLength(1);
		await manager.setServerDisabled("srv", true);
		expect(c.disconnect).toHaveBeenCalled();
		expect(await manager.listTools("srv")).toEqual([]);
		expect(manager.listServers()[0]?.toolCount).toBe(0);
	});

	it("registering the same server as disabled disconnects it and clears tools", async () => {
		const c = client();
		const manager = new InMemoryMcpManager({ clientFactory: async () => c });
		await manager.registerServer(reg);
		await manager.listTools("srv");
		await manager.registerServer({ ...(reg as object), disabled: true } as never);
		expect(c.disconnect).toHaveBeenCalled();
		expect(await manager.listTools("srv")).toEqual([]);
	});
});
