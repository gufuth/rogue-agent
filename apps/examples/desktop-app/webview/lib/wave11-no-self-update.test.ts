// @vitest-environment node
//
// Wave 11, item 1: this app never updates itself. No update address is
// configured, the shell never starts the update loop, and nothing on the
// screen can reach the update check, the indicator or the restart-to-apply.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("wave 11, item 1: no self-update surface", () => {
	it.each([
		"src-tauri/tauri.conf.json",
		"src-tauri/tauri.beta.conf.json",
		"src-tauri/tauri.nightly.conf.json",
		"src-tauri/tauri.windows.conf.json",
	])("%s configures no update address", (file) => {
		const json = JSON.parse(read(file));
		const endpoints = json?.plugins?.updater?.endpoints ?? [];
		expect(endpoints).toEqual([]);
		expect(JSON.stringify(json)).not.toMatch(/cline\/cline/);
	});

	it("the page and the sidebar do not mount the update hook, check or indicator", () => {
		for (const file of ["webview/app/page.tsx", "webview/components/agent-sidebar.tsx"]) {
			const text = read(file);
			expect(text, file).not.toMatch(/use-app-update|app-update-indicator/);
			expect(text, file).not.toMatch(/useAppUpdate|checkForUpdateAndNotify|AppUpdateIndicator/);
			expect(text, file).not.toContain("check-for-updates");
		}
	});

	it("the shell reports updates as always off", () => {
		const main = read("src-tauri/src/main.rs");
		const body = main.match(/fn updates_enabled\([^)]*\)\s*->\s*bool\s*\{([\s\S]*?)\n\}/);
		expect(body).not.toBeNull();
		expect(body?.[1].trim()).toBe("false");
	});
});
