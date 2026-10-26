import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The layout rules for short windows (welcome toolbar visible, undo confirm
// bar not covered) assume the window cannot be shrunk below this height.
describe("main window size limits", () => {
	const conf = JSON.parse(
		readFileSync(path.join(__dirname, "../../src-tauri/tauri.conf.json"), "utf8"),
	);
	const win = conf.app.windows[0];
	it("keeps a minimum height of at least 560", () => {
		expect(win.minHeight).toBeGreaterThanOrEqual(560);
		expect(win.minWidth).toBeGreaterThanOrEqual(720);
	});
	it("opens larger than the minimum", () => {
		expect(win.height).toBeGreaterThan(win.minHeight);
	});
});
