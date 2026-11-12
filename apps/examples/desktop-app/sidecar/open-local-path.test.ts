import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveOpenablePath } from "./commands";

describe("resolveOpenablePath", () => {
	const dir = mkdtempSync(join(tmpdir(), "ra-open-"));
	writeFileSync(join(dir, "index.html"), "<p>hi</p>");
	writeFileSync(join(dir, "run.bat"), "echo hi");

	it("allows a folder and a web page", () => {
		expect(resolveOpenablePath(dir)).toBe(dir);
		expect(resolveOpenablePath(join(dir, "index.html"))).toBe(join(dir, "index.html"));
	});
	it("refuses programs, relative paths and missing files", () => {
		expect(() => resolveOpenablePath(join(dir, "run.bat"))).toThrow();
		expect(() => resolveOpenablePath("index.html")).toThrow();
		expect(() => resolveOpenablePath(join(dir, "nope.html"))).toThrow();
		expect(() => resolveOpenablePath("")).toThrow();
	});
});
