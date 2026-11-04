import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	getToolOutputSettingsView,
	setToolOutputSettings,
} from "./tool-output-settings";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("tool output settings", () => {
	it("defaults to 8,000, saves a raise, and goes back with null", () => {
		const d = mkdtempSync(join(tmpdir(), "tos-"));
		dirs.push(d);
		expect(getToolOutputSettingsView(d, {}).limit).toBe(8_000);
		expect(setToolOutputSettings({ limit: 24_000 }, d, {}).limit).toBe(24_000);
		expect(setToolOutputSettings({ limit: null }, d, {}).limit).toBe(8_000);
	});
	it("reports an environment override", () => {
		const d = mkdtempSync(join(tmpdir(), "tos-"));
		dirs.push(d);
		const view = getToolOutputSettingsView(d, {
			CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS: "5000",
		});
		expect(view).toMatchObject({ limit: 5000, envOverride: true });
	});
	it("rejects a non-number", () => {
		expect(() => setToolOutputSettings({ limit: "x" }, "x", {})).toThrow();
	});
});
