// @vitest-environment node
//
// Wave 11, item 8: the tray "Quit" goes through the same running-task dialog as
// closing the window. This is a source-level check of the shell, because the
// native window and dialog cannot run in a unit test. The decision itself is
// already unit-tested in src-tauri/src/close_guard.rs; what this guards is that
// the tray no longer skips it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const main = readFileSync(
	path.resolve(__dirname, "..", "..", "src-tauri", "src", "main.rs"),
	"utf8",
);

describe("wave 11, item 8: tray quit asks first", () => {
	it("the tray Quit arm does not quit directly", () => {
		const arm = main.match(/TRAY_QUIT_MENU_ID\s*=>\s*([^\n]+)/);
		expect(arm).not.toBeNull();
		expect(arm?.[1]).not.toContain("quit_application");
		expect(arm?.[1]).toContain("handle_quit_request");
	});

	it("window close and tray Quit share one request handler", () => {
		expect(main).toMatch(/fn handle_quit_request\(app: &tauri::AppHandle\)/);
		const closeFn = main.match(
			/fn handle_close_request\(window: &tauri::Window\)\s*\{([\s\S]*?)\n\}/,
		);
		expect(closeFn?.[1]).toContain("handle_quit_request");
	});
});
