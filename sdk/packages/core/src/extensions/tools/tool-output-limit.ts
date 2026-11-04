/**
 * How much of one tool result the model is shown.
 *
 * The session builder cuts each tool result to this many characters before it
 * goes to the model (the middle is dropped; a cached copy stays readable). The
 * app screen shows more than the model sees, so the owner can raise the limit
 * here. Higher means more tokens re-sent on every later request.
 *
 * Stored in `<data dir>/settings/tool-output.json` as `{ "toolResultChars": n }`.
 * The environment variable CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS wins
 * over the file. The tools themselves keep at most 48,000 characters
 * (output-limits.ts), so a higher value has no effect past that.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultAccessSettingsDir } from "./access-mode";

export const resolveToolOutputSettingsDir = defaultAccessSettingsDir;

export const TOOL_OUTPUT_SETTINGS_FILE = "tool-output.json";
export const DEFAULT_TOOL_RESULT_CHARS = 8_000;
export const MIN_TOOL_RESULT_CHARS = 2_000;
export const MAX_TOOL_RESULT_CHARS = 48_000;

export function clampToolResultChars(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	return Math.min(
		MAX_TOOL_RESULT_CHARS,
		Math.max(MIN_TOOL_RESULT_CHARS, Math.floor(value)),
	);
}

/** The saved limit, or undefined when none is saved (use the built-in 8,000). */
export function readSavedToolResultChars(
	settingsDir: string | undefined = defaultAccessSettingsDir(),
): number | undefined {
	if (!settingsDir) return undefined;
	try {
		const parsed = JSON.parse(
			readFileSync(join(settingsDir, TOOL_OUTPUT_SETTINGS_FILE), "utf8").replace(
				/^﻿/,
				"",
			),
		) as Record<string, unknown>;
		return clampToolResultChars(parsed.toolResultChars);
	} catch {
		return undefined;
	}
}

/** Saves the limit; null goes back to the built-in default. */
export function saveToolResultChars(
	settingsDir: string,
	chars: number | null,
): number | undefined {
	const path = join(settingsDir, TOOL_OUTPUT_SETTINGS_FILE);
	const value = chars === null ? undefined : clampToolResultChars(chars);
	if (chars !== null && value === undefined) {
		throw new Error("Enter a number of characters.");
	}
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(
		temp,
		`${JSON.stringify(value === undefined ? {} : { toolResultChars: value }, null, "\t")}\n`,
		"utf8",
	);
	renameSync(temp, path);
	return value;
}
