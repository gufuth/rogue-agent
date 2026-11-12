// Wave 11, item 5: every command-capable connection and /shutdown need the
// per-launch secret. A client with no secret is refused, with or without an
// origin, and the browser-origin allowlist still applies on top.
import { describe, expect, it, vi } from "vitest";
import { createFetchHandler } from "./server";
import type { SidecarContext } from "./types";

const TOKEN = "per-launch-secret";

function server() {
	return { port: 3126, upgrade: vi.fn(() => true) };
}

function handler(onShutdown = vi.fn(async () => undefined)) {
	return {
		onShutdown,
		fetch: createFetchHandler({} as SidecarContext, onShutdown, TOKEN),
	};
}

describe("wave 11, item 5: helper API secret", () => {
	it("refuses a websocket with no secret and no origin", async () => {
		const s = server();
		const response = await handler().fetch(
			new Request("http://127.0.0.1:3126/transport"),
			s,
		);
		expect(s.upgrade).not.toHaveBeenCalled();
		expect(response?.status).toBe(404);
	});

	it("refuses a websocket with a trusted origin but no secret", async () => {
		const s = server();
		await handler().fetch(
			new Request("http://127.0.0.1:3126/transport", {
				headers: { origin: "tauri://localhost" },
			}),
			s,
		);
		expect(s.upgrade).not.toHaveBeenCalled();
	});

	it("refuses a websocket with the wrong secret", async () => {
		const s = server();
		await handler().fetch(
			new Request("http://127.0.0.1:3126/transport?approval_token=nope", {
				headers: { origin: "tauri://localhost" },
			}),
			s,
		);
		expect(s.upgrade).not.toHaveBeenCalled();
	});

	it("still accepts the shell and webview, which carry the secret", async () => {
		const s = server();
		await handler().fetch(
			new Request(`http://127.0.0.1:3126/transport?approval_token=${TOKEN}`, {
				headers: { origin: "tauri://localhost" },
			}),
			s,
		);
		expect(s.upgrade).toHaveBeenCalledWith(expect.any(Request), {
			data: { canApproveTools: true },
		});
	});

	it("still refuses a cross-origin page even with the secret", async () => {
		const s = server();
		await handler().fetch(
			new Request(`http://127.0.0.1:3126/transport?approval_token=${TOKEN}`, {
				headers: { origin: "https://attacker.example" },
			}),
			s,
		);
		expect(s.upgrade).not.toHaveBeenCalled();
	});

	it("refuses /shutdown with no secret, even with no origin", async () => {
		const h = handler();
		const response = await h.fetch(
			new Request("http://127.0.0.1:3126/shutdown", { method: "POST" }),
			server(),
		);
		expect(response?.status).toBe(403);
		await Promise.resolve();
		expect(h.onShutdown).not.toHaveBeenCalled();
	});

	it("refuses /shutdown with a trusted origin but no secret", async () => {
		const h = handler();
		const response = await h.fetch(
			new Request("http://127.0.0.1:3126/shutdown", {
				method: "POST",
				headers: { origin: "tauri://localhost" },
			}),
			server(),
		);
		expect(response?.status).toBe(403);
		expect(h.onShutdown).not.toHaveBeenCalled();
	});
});
