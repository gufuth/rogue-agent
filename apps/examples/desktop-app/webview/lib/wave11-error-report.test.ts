// @vitest-environment jsdom
//
// Wave 11, item 4: an error report never carries a key or a long raw string.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalFetch = globalThis.fetch;
const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));

beforeEach(() => {
	vi.resetModules();
	globalThis.fetch = fetchMock as unknown as typeof fetch;
	fetchMock.mockClear();
	(window as unknown as Record<string, unknown>).__SIDECAR_WS_ENDPOINT__ =
		"ws://127.0.0.1:3126/transport";
});
afterEach(() => {
	globalThis.fetch = originalFetch;
	delete (window as unknown as Record<string, unknown>).__SIDECAR_WS_ENDPOINT__;
});

async function sent(report: Record<string, unknown>) {
	const { desktopClient } = await import("./desktop-client");
	desktopClient.reportError(report as never);
	await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
	return JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
}

describe("wave 11, item 4: error reports are redacted and capped", () => {
	it("redacts keys in the message, the stack and the page address", async () => {
		const secret = "sk-or-" + "v1-abcdefghijklmnop1234";
		const error = new Error(`Request failed with key ${secret}`);
		error.stack = `Error: Authorization: Bearer abcdefghijklmnopqrstuv\n    at x (http://localhost/a.js?token=${secret})`;
		const body = await sent({
			operation: "webview.test",
			error,
			sourceUrl: `http://localhost/app?api_key=${secret}&x=1`,
		});
		const text = JSON.stringify(body);
		expect(text).not.toContain(secret);
		expect(text).not.toContain("abcdefghijklmnopqrstuv");
		expect(String(body.errorMessage)).toContain("[REDACTED]");
	});

	it("caps a very long message", async () => {
		const body = await sent({
			operation: "webview.test",
			error: new Error("x".repeat(100_000)),
		});
		expect(String(body.errorMessage).length).toBeLessThanOrEqual(500);
	});

	it("redacts a thrown string too", async () => {
		const body = await sent({
			operation: "webview.test",
			error: "password=hunter2hunter2 failed",
		});
		expect(String(body.errorMessage)).not.toContain("hunter2");
	});
});
