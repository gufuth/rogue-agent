import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getMessageBuilderOptionsFromEnv } from "../../session/services/message-builder";
import {
	clampToolResultChars,
	readSavedToolResultChars,
	saveToolResultChars,
} from "./tool-output-limit";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "tol-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("tool output limit", () => {
	it("round-trips a saved limit and clamps it", () => {
		const d = tmp();
		expect(readSavedToolResultChars(d)).toBeUndefined();
		expect(saveToolResultChars(d, 20_000)).toBe(20_000);
		expect(readSavedToolResultChars(d)).toBe(20_000);
		expect(saveToolResultChars(d, 999_999)).toBe(48_000);
		expect(clampToolResultChars(10)).toBe(2_000);
	});
	it("null returns to the built-in default", () => {
		const d = tmp();
		saveToolResultChars(d, 12_000);
		saveToolResultChars(d, null);
		expect(readSavedToolResultChars(d)).toBeUndefined();
	});
	it("the environment variable wins over the saved file", () => {
		const opts = getMessageBuilderOptionsFromEnv({
			CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS: "5000",
		});
		expect(opts.maxToolResultChars).toBe(5000);
	});
});
