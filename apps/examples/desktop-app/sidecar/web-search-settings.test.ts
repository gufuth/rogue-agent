import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sidecar resolves @cline/core to its built dist, which only has the new
// web search exports after the next SDK build. Point those exports at the
// source so this test runs against the code that ships.
vi.mock("@cline/core", async (importOriginal) => {
	const original = await importOriginal<Record<string, unknown>>();
	const store = await import(
		"../../../../sdk/packages/core/src/extensions/tools/executors/web-search-settings"
	);
	const search = await import(
		"../../../../sdk/packages/core/src/extensions/tools/executors/web-search"
	);
	return {
		...original,
		readBraveApiKey: search.readBraveApiKey,
		readWebSearchSettings: store.readWebSearchSettings,
		saveWebSearchSettings: store.saveWebSearchSettings,
	};
});

import {
	getWebSearchSettingsView,
	setWebSearchSettings,
} from "./web-search-settings";

// Built at run time so no key-shaped literal sits in the source.
const fakeKey = ["test", "key", String(Date.now())].join("-");

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "sidecar-web-search-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("web search settings commands", () => {
	it("starts empty and says only whether a key is set", () => {
		expect(getWebSearchSettingsView(dir, {})).toEqual({
			provider: null,
			searxngUrl: null,
			keySet: false,
			envOverrides: { provider: false, searxngUrl: false, key: false },
		});
	});

	it("saves a key without ever returning it", () => {
		const view = setWebSearchSettings(
			{ provider: "brave-api", braveApiKey: fakeKey },
			dir,
			{},
		);
		expect(view.keySet).toBe(true);
		expect(view.provider).toBe("brave-api");
		expect(JSON.stringify(view)).not.toContain(fakeKey);
		expect(JSON.stringify(getWebSearchSettingsView(dir, {}))).not.toContain(
			fakeKey,
		);
	});

	it("reports which values an environment variable overrides", () => {
		const view = getWebSearchSettingsView(dir, {
			ROGUE_WEB_SEARCH_PROVIDER: "searxng",
			ROGUE_SEARXNG_URL: "http://x",
			ROGUE_BRAVE_SEARCH_API_KEY: fakeKey,
		});
		expect(view.envOverrides).toEqual({ provider: true, searxngUrl: true, key: true });
		expect(view.keySet).toBe(true);
		expect(JSON.stringify(view)).not.toContain(fakeKey);
	});

	it("rejects bad requests in plain words and does not echo the key in errors", () => {
		expect(() => setWebSearchSettings({ provider: "bing" }, dir, {})).toThrow(
			/three search options/,
		);
		expect(() => setWebSearchSettings(undefined, dir, {})).toThrow(
			/three search options/,
		);
		expect(() =>
			setWebSearchSettings({ provider: "searxng", searxngUrl: 5 }, dir, {}),
		).toThrow(/must be text/);
		let message = "";
		try {
			setWebSearchSettings(
				{ provider: "searxng", braveApiKey: fakeKey },
				dir,
				{},
			);
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toMatch(/SearXNG/);
		expect(message).not.toContain(fakeKey);
	});

	it("removes a saved key on request", () => {
		setWebSearchSettings({ provider: "brave-api", braveApiKey: fakeKey }, dir, {});
		const view = setWebSearchSettings(
			{ provider: "duckduckgo", clearBraveKey: true },
			dir,
			{},
		);
		expect(view.keySet).toBe(false);
		expect(readFileSync(join(dir, "web-search.json"), "utf8")).toContain("duckduckgo");
	});
});
