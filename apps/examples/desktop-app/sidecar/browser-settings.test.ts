import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cline/core", () => ({ resolveClineDataDir: () => tmpdir() }));

import { chromeUserDataDir, clearBrowserData, getBrowserSettingsView } from "./browser-settings";

describe("browser settings", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ra-browser-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("says Chrome is not ready when the port file is missing", () => {
		const env = { ROGUE_CHROME_USER_DATA: join(dir, "chrome") };
		expect(getBrowserSettingsView(env, join(dir, "own")).chromeReady).toBe(false);
	});

	it("says Chrome is ready when the port file holds a port", () => {
		const chrome = join(dir, "chrome");
		mkdirSync(chrome);
		writeFileSync(join(chrome, "DevToolsActivePort"), "9222\n/devtools/browser/abc\n");
		const view = getBrowserSettingsView({ ROGUE_CHROME_USER_DATA: chrome }, join(dir, "own"));
		expect(view.chromeReady).toBe(true);
	});

	it("rejects a port file that is not a number", () => {
		const chrome = join(dir, "chrome");
		mkdirSync(chrome);
		writeFileSync(join(chrome, "DevToolsActivePort"), "oops\n");
		expect(getBrowserSettingsView({ ROGUE_CHROME_USER_DATA: chrome }, join(dir, "own")).chromeReady).toBe(false);
	});

	it("clears only the agent's own profile", () => {
		const own = join(dir, "own");
		const chrome = join(dir, "chrome");
		mkdirSync(own);
		mkdirSync(chrome);
		writeFileSync(join(own, "Cookies"), "x");
		writeFileSync(join(chrome, "Cookies"), "keep");
		const view = clearBrowserData({ ROGUE_CHROME_USER_DATA: chrome }, own);
		expect(view.ownProfileExists).toBe(false);
		expect(existsSync(join(chrome, "Cookies"))).toBe(true);
	});

	it("defaults to the standard Chrome folder", () => {
		expect(chromeUserDataDir({ LOCALAPPDATA: "C:\\L" })).toBe(join("C:\\L", "Google", "Chrome", "User Data"));
	});
});
