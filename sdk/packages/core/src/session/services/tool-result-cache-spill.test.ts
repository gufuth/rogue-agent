import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ToolResultCache } from "./tool-result-cache";

describe("ToolResultCache disk spill", () => {
	const dirs: string[] = [];

	afterEach(() => {
		for (const dir of dirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("spills results over 6,000 chars to disk and keeps 2K head + path + 2K tail", () => {
		const spillDir = mkdtempSync(join(tmpdir(), "rogue-spill-"));
		dirs.push(spillDir);
		const cache = new ToolResultCache("sess-1", undefined, spillDir);
		const payload = `${"A".repeat(2_500)}${"M".repeat(3_000)}${"Z".repeat(2_500)}`;

		const res = cache.spillLargeResult("call/1:bad?id", payload);
		expect(res.spilled).toBe(true);
		expect(res.path).toBeDefined();
		expect(existsSync(res.path!)).toBe(true);
		expect(readFileSync(res.path!, "utf8")).toBe(payload);
		expect(res.text.startsWith("A".repeat(2_000))).toBe(true);
		expect(res.text.endsWith("Z".repeat(2_000))).toBe(true);
		expect(res.text).toContain(res.path!);
		expect(res.text.length).toBeLessThan(payload.length);
	});

	it("does not spill small outputs", () => {
		const spillDir = mkdtempSync(join(tmpdir(), "rogue-spill-"));
		dirs.push(spillDir);
		const cache = new ToolResultCache("sess-2", undefined, spillDir);
		const res = cache.spillLargeResult("call-2", "short output");
		expect(res).toEqual({ spilled: false, text: "short output" });
	});
});
