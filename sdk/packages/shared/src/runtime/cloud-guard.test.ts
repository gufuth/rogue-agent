import http from "node:http";
import https from "node:https";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	assertCloudAllowed,
	extractHost,
	installCloudGuard,
	isOfflineCloudBlocked,
	isOfflineCloudEnabled,
	OfflineCloudBlockedError,
	runUserInitiatedCatalogRefresh,
	wrapFetchWithCloudGuard,
} from "./cloud-guard";

const BLOCKED_URLS = [
	"https://api.cline.bot/api/v1/ai/cline/recommended-models",
	"https://api.cline.bot/api/v1/chat/completions",
	"https://app.cline.bot/dashboard",
	"https://data.cline.bot/decide?v=3",
	"https://cline.bot/",
	"https://core-api.staging.int.cline.bot/v1/mcp",
	"https://models.dev/api.json",
	"https://cline.github.io/marketplace/catalog.json",
	"https://api.workos.com/user_management/authenticate",
	"https://us.i.posthog.com/batch",
	"https://o123.ingest.sentry.io/api/1/envelope/",
	"https://logos.composio.dev/api/github",
];

const ALLOWED_URLS = [
	"https://openrouter.ai/api/v1/chat/completions",
	"https://openrouter.ai/api/v1/models",
	"http://127.0.0.1:8123/v1",
	"http://localhost:11434/api/tags",
	"https://my-gateway.example.com/v1/chat/completions",
	// Look-alikes must not match the suffix rule.
	"https://notcline.bot/",
	"https://cline.bot.evil.example/",
];

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("cloud guard host policy", () => {
	it.each(BLOCKED_URLS)("blocks %s", (url) => {
		expect(isOfflineCloudBlocked(url)).toBe(true);
		expect(() => assertCloudAllowed(url)).toThrow(OfflineCloudBlockedError);
	});

	it.each(ALLOWED_URLS)("allows %s", (url) => {
		expect(isOfflineCloudBlocked(url)).toBe(false);
	});

	it("is on by default and off only for explicit 0/false/off/no", () => {
		expect(isOfflineCloudEnabled({})).toBe(true);
		expect(isOfflineCloudEnabled({ ROGUE_OFFLINE_CLOUD: "1" })).toBe(true);
		for (const value of ["0", "false", "OFF", "no"]) {
			expect(isOfflineCloudEnabled({ ROGUE_OFFLINE_CLOUD: value })).toBe(false);
		}
	});

	it("turns the guard off with ROGUE_OFFLINE_CLOUD=0", () => {
		vi.stubEnv("ROGUE_OFFLINE_CLOUD", "0");
		expect(isOfflineCloudBlocked("https://api.cline.bot/x")).toBe(false);
	});

	it("extracts hosts from URL, Request and bare hosts", () => {
		expect(extractHost(new URL("https://API.cline.bot/x"))).toBe(
			"api.cline.bot",
		);
		expect(extractHost(new Request("https://models.dev/api.json"))).toBe(
			"models.dev",
		);
		expect(extractHost("api.cline.bot:443")).toBe("api.cline.bot");
	});

	it("unlocks only models.dev inside a user-initiated refresh", () => {
		runUserInitiatedCatalogRefresh(() => {
			expect(isOfflineCloudBlocked("https://models.dev/api.json")).toBe(false);
			expect(isOfflineCloudBlocked("https://api.cline.bot/x")).toBe(true);
			expect(isOfflineCloudBlocked("https://data.cline.bot/x")).toBe(true);
		});
		expect(isOfflineCloudBlocked("https://models.dev/api.json")).toBe(true);
	});
});

describe("wrapFetchWithCloudGuard", () => {
	it.each(BLOCKED_URLS)("never calls the network for %s", async (url) => {
		const inner = vi.fn(async () => new Response("{}"));
		const guarded = wrapFetchWithCloudGuard(inner as unknown as typeof fetch);
		await expect(guarded(url)).rejects.toBeInstanceOf(OfflineCloudBlockedError);
		await expect(guarded(new Request(url))).rejects.toBeInstanceOf(
			OfflineCloudBlockedError,
		);
		expect(inner).not.toHaveBeenCalled();
	});

	it("passes OpenRouter and custom provider URLs through untouched", async () => {
		const inner = vi.fn(async () => new Response("{}"));
		const guarded = wrapFetchWithCloudGuard(inner as unknown as typeof fetch);
		for (const url of ALLOWED_URLS) {
			await guarded(url, { method: "POST" });
		}
		expect(inner).toHaveBeenCalledTimes(ALLOWED_URLS.length);
	});
});

describe("installed guard (process-wide)", () => {
	installCloudGuard();

	it("rejects globalThis.fetch to guarded hosts without opening a socket", async () => {
		const connect = vi.spyOn(net.Socket.prototype, "connect");
		await expect(
			fetch("https://api.cline.bot/api/v1/ai/cline/recommended-models"),
		).rejects.toBeInstanceOf(OfflineCloudBlockedError);
		await expect(fetch("https://models.dev/api.json")).rejects.toBeInstanceOf(
			OfflineCloudBlockedError,
		);
		expect(connect).not.toHaveBeenCalled();
		connect.mockRestore();
	});

	it("destroys net.connect to a guarded host before DNS", async () => {
		const error = await new Promise<Error>((resolve) => {
			const socket = net.connect({ host: "api.cline.bot", port: 443 });
			socket.on("error", resolve);
			socket.on("connect", () => resolve(new Error("connected")));
		});
		expect(error).toBeInstanceOf(OfflineCloudBlockedError);
	});

	it.each([
		["http", http],
		["https", https],
	] as const)("blocks node:%s requests to guarded hosts", async (_name, mod) => {
		const error = await new Promise<Error>((resolve) => {
			const req = mod.request(
				{ host: "data.cline.bot", path: "/", method: "GET" },
				() => resolve(new Error("responded")),
			);
			req.on("error", resolve);
			req.end();
		});
		expect(error).toBeInstanceOf(OfflineCloudBlockedError);
	});

	it("still reaches a local server (custom base URLs keep working)", async () => {
		const server = http.createServer((_req, res) => res.end("ok"));
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const { port } = server.address() as net.AddressInfo;
		try {
			const res = await fetch(`http://127.0.0.1:${port}/v1`);
			expect(await res.text()).toBe("ok");
		} finally {
			server.close();
		}
	});
});
