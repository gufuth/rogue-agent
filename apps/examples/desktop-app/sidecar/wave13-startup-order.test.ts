import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeAndNpxFound } from "./mcp";

describe("wave 13: starter tools and PATH", () => {
	it("PATH is restored before the starter tools are seeded", () => {
		const text = readFileSync(join(__dirname, "index.ts"), "utf8");
		const restore = text.indexOf("await restoreWindowsPath()");
		const seed = text.indexOf("seedDefaultMcpServers()");
		expect(restore).toBeGreaterThan(-1);
		expect(seed).toBeGreaterThan(-1);
		expect(restore).toBeLessThan(seed);
	});
	it("npx alone is not enough: Node itself must be found too", () => {
		const dir = mkdtempSync(join(tmpdir(), "ra-path-"));
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "npx.cmd"), "");
		const env = { PATH: dir, PATHEXT: ".EXE;.CMD" };
		expect(nodeAndNpxFound(env)).toBe(false);
		writeFileSync(join(dir, "node.exe"), "");
		expect(nodeAndNpxFound(env)).toBe(true);
	});
});
