import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Wave 13 item 25: guard against a suite that silently collects zero tests.
 * The config sets passWithNoTests false; this also proves the package has test
 * files and that they declare real test cases.
 */
function testFiles(dir: string): string[] {
	const found: string[] = [];
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) {
			if (name !== "node_modules") found.push(...testFiles(full));
		} else if (name.endsWith(".test.ts")) {
			found.push(full);
		}
	}
	return found;
}

describe("suite collects tests", () => {
	it("has test files under src that declare more than zero test cases", () => {
		const files = testFiles(join(__dirname));
		expect(files.length).toBeGreaterThan(1);
		let cases = 0;
		for (const file of files) {
			cases += (readFileSync(file, "utf8").match(/^\s*(it|test)\(/gm) ?? [])
				.length;
		}
		expect(cases).toBeGreaterThan(0);
	});
});
