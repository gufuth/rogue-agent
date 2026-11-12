import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("wave 13: chat diagnostic exit code", () => {
	it("does not always exit with 0", () => {
		const text = readFileSync(join(__dirname, "chat-test.ts"), "utf8");
		expect(text).not.toContain("process.exit(0)");
		expect(text).toContain("exitCode = 1");
		expect(text).toContain("process.exit(exitCode)");
	});
});
