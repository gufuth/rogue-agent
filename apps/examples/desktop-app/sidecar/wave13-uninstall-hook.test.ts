import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("wave 13: uninstall removes every product-owned folder", () => {
	const hook = readFileSync(
		join(__dirname, "..", "src-tauri", "nsis", "installer-hooks.nsh"),
		"utf8",
	);
	const post = hook.slice(hook.indexOf("NSIS_HOOK_POSTUNINSTALL"));
	const back = String.fromCharCode(92);
	for (const dir of ["bin" + back + "bundled-plugins", "bin" + back + "killtree", "legal"]) {
		it("removes " + dir, () => {
			expect(post).toContain('RMDir /r "$INSTDIR' + back + dir + '"');
		});
	}
	it("never removes the whole user data folder", () => {
		expect(post).not.toMatch(/RMDir \/r "\$(APPDATA|LOCALAPPDATA)/);
	});
});
