// Wave 15, item 12 (A4): a window that cannot be reached is cleaned up the same
// way as one that closed, exactly once, whichever path notices first.
import { beforeEach, describe, expect, it, vi } from "vitest";

const oauth = vi.fn((_o: object) => 0);
const mcp = vi.fn((_o: object) => 0);
const composio = vi.fn((_o: object) => undefined);
vi.mock("./oauth-login", async (orig) => ({
	...(await orig<typeof import("./oauth-login")>()),
	cancelProviderOAuthLoginsForOwner: (o: object) => oauth(o),
}));
vi.mock("./mcp-oauth", async (orig) => ({
	...(await orig<typeof import("./mcp-oauth")>()),
	cancelMcpOAuthAuthorizationsForOwner: (o: object) => mcp(o),
}));
vi.mock("./composio", async (orig) => ({
	...(await orig<typeof import("./composio")>()),
	abandonComposioConnectsForOwner: (o: object) => composio(o),
}));

import { createWebSocketHandler } from "./server";
import type { SidecarContext } from "./types";

const deadSocket = () => ({
	send: () => {
		throw new Error("socket closed");
	},
});
const makeCtx = () => {
	const clients = new Set<unknown>();
	return {
		clients,
		ctx: {
			wsClients: clients,
			pendingApprovals: new Map(),
		} as unknown as SidecarContext,
	};
};

beforeEach(() => {
	oauth.mockClear();
	mcp.mockClear();
	composio.mockClear();
});

describe("wave 15: one disconnect cleanup for every way a window goes away", () => {
	it("a reply that cannot be delivered cleans up the owner's pending sign-ins", async () => {
		const { ctx, clients } = makeCtx();
		const handler = createWebSocketHandler(ctx);
		const ws = deadSocket();
		clients.add(ws);
		await handler.message(ws as never, "not json");
		expect(clients.has(ws)).toBe(false);
		expect(oauth).toHaveBeenCalledTimes(1);
		expect(mcp).toHaveBeenCalledTimes(1);
		expect(composio).toHaveBeenCalledTimes(1);
	});

	it("a socket close after a failed reply does not clean up a second time", async () => {
		const { ctx, clients } = makeCtx();
		const handler = createWebSocketHandler(ctx);
		const ws = deadSocket();
		clients.add(ws);
		await handler.message(ws as never, "not json");
		handler.close(ws as never);
		expect(oauth).toHaveBeenCalledTimes(1);
		expect(mcp).toHaveBeenCalledTimes(1);
		expect(composio).toHaveBeenCalledTimes(1);
	});

	it("a broadcast that cannot reach a window cleans it up too", () => {
		const { ctx } = makeCtx();
		const handler = createWebSocketHandler(ctx);
		const ws = deadSocket();
		handler.open(ws as never);
		expect(oauth).toHaveBeenCalledTimes(1);
		handler.close(ws as never);
		expect(oauth).toHaveBeenCalledTimes(1);
	});

	it("a normal close still cleans up once", () => {
		const { ctx } = makeCtx();
		const handler = createWebSocketHandler(ctx);
		const ws = { send: () => undefined };
		handler.open(ws as never);
		handler.close(ws as never);
		handler.close(ws as never);
		expect(oauth).toHaveBeenCalledTimes(1);
		expect(composio).toHaveBeenCalledTimes(1);
	});
});
