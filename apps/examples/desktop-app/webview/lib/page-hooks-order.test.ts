import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("startup hook order and native tray command routing", () => {
	it("places zero React hooks after shouldShowBootScreen early return in page.tsx", () => {
		const pageSource = readFileSync(
			join(__dirname, "..", "app", "page.tsx"),
			"utf8",
		);
		const bootMarker = "shouldShowBootScreen(";
		const idx = pageSource.indexOf(bootMarker);
		expect(idx).toBeGreaterThan(-1);
		const afterBootReturn = pageSource.slice(idx);
		const hookMatch = afterBootReturn.match(
			/\buse(State|Effect|Memo|Callback|Ref)\s*\(/,
		);
		expect(hookMatch).toBeNull();
	});

	it("routes set_minimize_to_tray through NATIVE_COMMANDS in desktop-client.ts", () => {
		const clientSource = readFileSync(
			join(__dirname, "desktop-client.ts"),
			"utf8",
		);
		expect(clientSource).toContain('"set_minimize_to_tray"');
	});
});
