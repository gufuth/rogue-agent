import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_LOG_FILE_NAME, buildDiagnosticsReport } from "./diagnostics";

let dataDir = "";
const saved: Record<string, string | undefined> = {};
const KEYS = ["CLINE_DATA_DIR", "CLINE_SESSION_DATA_DIR", "CLINE_LOG_PATH"];

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "rogue-applog-"));
	for (const key of KEYS) {
		saved[key] = process.env[key];
		delete process.env[key];
	}
	process.env.CLINE_DATA_DIR = dataDir;
	mkdirSync(join(dataDir, "logs"), { recursive: true });
});
afterEach(() => {
	for (const key of KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	rmSync(dataDir, { recursive: true, force: true });
});

describe("1.0.0: the app's own error log is part of Export diagnostics", () => {
	it("names the Rust-side log file app.log", () => {
		expect(APP_LOG_FILE_NAME).toBe("app.log");
	});

	it("includes the tail of app.log (panics and backend errors) in the report", () => {
		writeFileSync(
			join(dataDir, "logs", APP_LOG_FILE_NAME),
			"2026-11-13T22:00:00Z [panic] boom at main.rs:1\n",
		);
		const { text } = buildDiagnosticsReport([]);
		expect(text).toContain("app.log");
		expect(text).toContain("[panic] boom at main.rs:1");
	});
});
