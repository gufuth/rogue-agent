import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolContext } from "@cline/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBraveApiKey, createWebSearchExecutor } from "./web-search";
import {
	BRAVE_KEY_FILE,
	readWebSearchSettings,
	saveWebSearchSettings,
	validateSearxngUrl,
	WEB_SEARCH_SETTINGS_FILE,
} from "./web-search-settings";

const ctx = (): AgentToolContext => ({
	agentId: "a",
	iteration: 1,
	sessionId: "s1",
});

// Built at run time so no key-shaped literal sits in the source.
const fakeKey = ["test", "key", String(Date.now())].join("-");

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "web-search-settings-"));
	vi.stubEnv("ROGUE_WEB_SEARCH_PROVIDER", "");
	vi.stubEnv("ROGUE_SEARXNG_URL", "");
	vi.stubEnv("ROGUE_BRAVE_SEARCH_API_KEY", "");
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("web search settings store", () => {
	it("reads nothing as 'no choice', and ignores a broken or unknown file", () => {
		expect(readWebSearchSettings(dir)).toEqual({ provider: null, searxngUrl: null });
		writeFileSync(join(dir, WEB_SEARCH_SETTINGS_FILE), "{not json");
		expect(readWebSearchSettings(dir).provider).toBeNull();
		writeFileSync(
			join(dir, WEB_SEARCH_SETTINGS_FILE),
			JSON.stringify({ provider: "bing", searxngUrl: " http://x " }),
		);
		expect(readWebSearchSettings(dir)).toEqual({ provider: null, searxngUrl: "http://x" });
		expect(readWebSearchSettings(undefined).provider).toBeNull();
	});

	it("saves the choice and the address, and a key that readBraveApiKey finds", () => {
		saveWebSearchSettings(
			dir,
			{ provider: "brave-api", searxngUrl: "http://localhost:8080/", braveApiKey: ` ${fakeKey} ` },
			false,
		);
		expect(readWebSearchSettings(dir)).toEqual({
			provider: "brave-api",
			searxngUrl: "http://localhost:8080",
		});
		expect(readBraveApiKey({}, dir)).toBe(fakeKey);
		// The choice file holds no key.
		expect(readFileSync(join(dir, WEB_SEARCH_SETTINGS_FILE), "utf8")).not.toContain(fakeKey);
	});

	it("keeps the saved key when none is typed, and removes it on request", () => {
		saveWebSearchSettings(dir, { provider: "brave-api", braveApiKey: fakeKey }, false);
		saveWebSearchSettings(dir, { provider: "brave-api" }, true);
		expect(readBraveApiKey({}, dir)).toBe(fakeKey);
		saveWebSearchSettings(dir, { provider: "duckduckgo", clearBraveKey: true }, true);
		expect(readBraveApiKey({}, dir)).toBeUndefined();
		expect(existsSync(join(dir, BRAVE_KEY_FILE))).toBe(false);
	});

	it("refuses incomplete choices in plain words and writes nothing", () => {
		expect(() =>
			saveWebSearchSettings(dir, { provider: "brave-api" }, false),
		).toThrow(/Paste a Brave Search API key first/);
		expect(() =>
			saveWebSearchSettings(dir, { provider: "searxng" }, false),
		).toThrow(/address of your SearXNG server/);
		expect(() =>
			saveWebSearchSettings(dir, { provider: "searxng", searxngUrl: "ftp://x" }, false),
		).toThrow(/http:\/\/ or https:\/\//);
		expect(() =>
			saveWebSearchSettings(dir, { provider: "brave-api", braveApiKey: "two words" }, false),
		).toThrow(/no spaces/);
		expect(() =>
			saveWebSearchSettings(dir, { provider: "bing" as never }, false),
		).toThrow(/three search options/);
		// Removing the key while choosing Brave also needs a key.
		expect(() =>
			saveWebSearchSettings(dir, { provider: "brave-api", clearBraveKey: true }, true),
		).toThrow(/Paste a Brave Search API key first/);
		expect(existsSync(join(dir, WEB_SEARCH_SETTINGS_FILE))).toBe(false);
		expect(existsSync(join(dir, BRAVE_KEY_FILE))).toBe(false);
	});

	it("validates a SearXNG address", () => {
		expect(validateSearxngUrl(" https://s.example/ ")).toBe("https://s.example");
		expect(() => validateSearxngUrl("not a url")).toThrow(/web address/);
	});
});

describe("search executor reads the settings on every search", () => {
	function jsonFetch() {
		const calls: string[] = [];
		const impl = vi.fn(async (input: string | URL | Request) => {
			calls.push(String(input));
			return new Response(
				JSON.stringify({ results: [{ title: "T", url: "https://t.example/", content: "s" }] }),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});
		return { impl, calls };
	}

	it("follows a saved SearXNG choice without being recreated, and a changed address", async () => {
		const { impl, calls } = jsonFetch();
		const exec = createWebSearchExecutor({ settingsDir: dir, fetchImpl: impl });
		saveWebSearchSettings(dir, { provider: "searxng", searxngUrl: "http://one.test:8080" }, false);
		await exec("hello", undefined, ctx());
		saveWebSearchSettings(dir, { provider: "searxng", searxngUrl: "http://two.test:9090" }, false);
		await exec("hello", undefined, ctx());
		expect(calls).toEqual([
			"http://one.test:8080/search?q=hello&format=json",
			"http://two.test:9090/search?q=hello&format=json",
		]);
	});

	it("env variables win over the saved choice", async () => {
		const { impl, calls } = jsonFetch();
		const exec = createWebSearchExecutor({ settingsDir: dir, fetchImpl: impl });
		saveWebSearchSettings(dir, { provider: "searxng", searxngUrl: "http://saved.test" }, false);
		vi.stubEnv("ROGUE_SEARXNG_URL", "http://env.test");
		await exec("hello", undefined, ctx());
		expect(calls[0]).toBe("http://env.test/search?q=hello&format=json");
	});

	it("uses a saved Brave key as a header only and never prints it", async () => {
		const seen: Array<Record<string, string>> = [];
		const impl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			seen.push(init?.headers as Record<string, string>);
			return new Response(
				JSON.stringify({ web: { results: [{ title: "A", url: "https://a.example/", description: "d" }] } }),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});
		saveWebSearchSettings(dir, { provider: "brave-api", braveApiKey: fakeKey }, false);
		const exec = createWebSearchExecutor({ settingsDir: dir, fetchImpl: impl });
		const out = await exec("hello", undefined, ctx());
		expect(seen[0]?.["X-Subscription-Token"]).toBe(fakeKey);
		expect(out).toContain("Brave Search API");
		expect(out).not.toContain(fakeKey);
	});

	it("saved 'free' beats an auto-picked Brave key, and the error never contains the key", async () => {
		saveWebSearchSettings(dir, { provider: "brave-api", braveApiKey: fakeKey }, false);
		saveWebSearchSettings(dir, { provider: "duckduckgo" }, true);
		const calls: string[] = [];
		const impl = vi.fn(async (input: string | URL | Request) => {
			calls.push(String(input));
			return new Response("blocked", { status: 429 });
		});
		const exec = createWebSearchExecutor({
			settingsDir: dir,
			fetchImpl: impl,
			resolver: async () => ["52.149.246.39"],
		});
		const err = await exec("x", undefined, ctx()).catch((e: Error) => e);
		expect(calls[0]).toContain("html.duckduckgo.com");
		expect(String((err as Error).message)).not.toContain(fakeKey);
	});
});
