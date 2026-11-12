// Wave 14, item 10: a reply that cannot be delivered (the window went away)
// is a disconnected client, not a helper crash.
import { describe, expect, it } from "vitest";
import { createWebSocketHandler } from "./server";
import type { SidecarContext } from "./types";

describe("wave 14: undeliverable replies do not throw", () => {
	it("a refused message whose reply cannot be sent resolves quietly", async () => {
		const clients = new Set<unknown>();
		const handler = createWebSocketHandler({
			wsClients: clients,
		} as unknown as SidecarContext);
		const ws = {
			send: () => {
				throw new Error("socket closed");
			},
		};
		clients.add(ws);
		await expect(
			handler.message(ws as never, "not json"),
		).resolves.toBeUndefined();
		// The dead client is dropped so nothing else is sent to it.
		expect(clients.has(ws)).toBe(false);
	});
});
