import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rotateHubLogIfLarge } from "./index";

describe("rotateHubLogIfLarge", () => {
	it("leaves a small log alone", () => {
		const dir = mkdtempSync(join(tmpdir(), "hublog-"));
		const log = join(dir, "hub-daemon.log");
		writeFileSync(log, "small");
		expect(rotateHubLogIfLarge(log, 100)).toBe(false);
		expect(readFileSync(log, "utf8")).toBe("small");
	});
	it("moves a big log aside so a new one starts", () => {
		const dir = mkdtempSync(join(tmpdir(), "hublog-"));
		const log = join(dir, "hub-daemon.log");
		writeFileSync(log, "x".repeat(200));
		expect(rotateHubLogIfLarge(log, 100)).toBe(true);
		expect(existsSync(log)).toBe(false);
		expect(readFileSync(`${log}.1`, "utf8").length).toBe(200);
	});
	it("does nothing when there is no log yet", () => {
		expect(rotateHubLogIfLarge(join(tmpdir(), "nope-zzz", "x.log"), 100)).toBe(false);
	});
});
