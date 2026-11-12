// Wave 14, item 12: Clear browser data and the screen name the same folder.
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clearBrowserData, getBrowserSettingsView, ownProfileDir } from "./browser-settings";

describe("wave 14: the browser data folder is named", () => {
	it("the view names the folder that Clear browser data erases", () => {
		const dir = mkdtempSync(join(tmpdir(), "ra-bp-"));
		const profile = join(dir, "browser-profile");
		mkdirSync(profile);
		writeFileSync(join(profile, "Cookies"), "x");
		const view = getBrowserSettingsView({}, profile);
		expect(view.ownProfilePath).toBe(profile);
		const after = clearBrowserData({}, profile);
		expect(existsSync(profile)).toBe(false);
		expect(after.ownProfilePath).toBe(profile);
		expect(after.ownProfileExists).toBe(false);
	});

	it("the default folder is the agent browser's own folder, not the window's data", () => {
		expect(ownProfileDir()).toMatch(/browser-profile$/);
		expect(ownProfileDir()).not.toMatch(/dev\.rogueagent\.desktop/);
	});
});
