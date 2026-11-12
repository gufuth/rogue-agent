import { describe, expect, it, vi } from "vitest";
import { createWebSocketHandler } from "./server";
import type { SidecarContext } from "./types";

function client() {
	return { send: vi.fn(), data: {} } as never as {
		send: ReturnType<typeof vi.fn>;
	};
}

const bad: Array<[string, string]> = [
	["null", "null"],
	["a number", "5"],
	["a list", "[]"],
	["a text", '"hello"'],
	["no command", '{"id":"1"}'],
	["a command that is not text", '{"id":"1","command":7}'],
	["an id that is not text", '{"id":5,"command":"ping"}'],
	["no id", '{"command":"ping"}'],
];

describe("wave 9, item 11: the sidecar checks every message before using it", () => {
	for (const [name, raw] of bad) {
		it(`answers ${name} with a plain refusal and does not throw`, async () => {
			const handler = createWebSocketHandler({} as SidecarContext);
			const ws = client();
			await expect(handler.message(ws as never, raw)).resolves.toBeUndefined();
			expect(ws.send).toHaveBeenCalledTimes(1);
			const reply = JSON.parse(String(ws.send.mock.calls[0][0]));
			expect(reply.ok).toBe(false);
			expect(typeof reply.error).toBe("string");
			expect(typeof reply.id).toBe("string");
		});
	}
});
