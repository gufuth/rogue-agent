// Wave 14, item 20: the spend ledger re-reads localStorage before every write,
// which is only race-free inside one renderer. This guard pins the product
// assumption that makes that enough: one process (single-instance plugin) and
// one window ("main"). If a second window is ever added, the helper must
// become the single ledger writer and this test must be replaced.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const desktopDir = resolve(__dirname, "..", "..", "..");

describe("wave 14, item 20: one window, one instance", () => {
	it("the app declares exactly one window and the single-instance plugin", () => {
		const conf = JSON.parse(
			readFileSync(resolve(desktopDir, "src-tauri", "tauri.conf.json"), "utf8"),
		) as { app: { windows: Array<{ label: string }> } };
		expect(conf.app.windows.map((w) => w.label)).toEqual(["main"]);
		const main = readFileSync(resolve(desktopDir, "src-tauri", "src", "main.rs"), "utf8");
		expect(main).toContain("tauri_plugin_single_instance::init");
		expect(main).not.toMatch(/WebviewWindowBuilder::new/);
	});
});
