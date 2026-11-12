import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	appendBoundedLine,
	appendBoundedLineSync,
	boundRecord,
} from "./bounded-log";

const limits = { maxBytes: 1000, keep: 2 };

describe("wave 13: one record cannot pass the cap", () => {
	it("sync append of an oversized record stays under the cap", () => {
		const dir = mkdtempSync(join(tmpdir(), "ra-bl-"));
		const file = join(dir, "s.log");
		appendBoundedLineSync(file, `${"x".repeat(5000)}\n`, limits);
		expect(statSync(file).size).toBeLessThanOrEqual(limits.maxBytes);
		expect(readFileSync(file, "utf8")).toContain("omittedBytes");
	});
	it("async append of an oversized record stays under the cap", async () => {
		const dir = mkdtempSync(join(tmpdir(), "ra-bl-"));
		const file = join(dir, "a.log");
		await appendBoundedLine(file, `${"y".repeat(5000)}\n`, limits);
		expect(statSync(file).size).toBeLessThanOrEqual(limits.maxBytes);
	});
	it("a normal record is written unchanged", () => {
		expect(boundRecord("hello\n", 1000)).toBe("hello\n");
	});
});
