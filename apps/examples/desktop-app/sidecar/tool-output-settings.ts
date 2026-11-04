import {
	DEFAULT_TOOL_RESULT_CHARS,
	MAX_TOOL_RESULT_CHARS,
	MIN_TOOL_RESULT_CHARS,
	readSavedToolResultChars,
	resolveToolOutputSettingsDir,
	saveToolResultChars,
} from "@cline/core";

/**
 * Settings > General > Tool output. How much of one tool result the model
 * sees. The app screen shows more than that; this lets the owner raise it.
 */
export interface ToolOutputSettingsView {
	/** The limit in force (saved value or the built-in default). */
	limit: number;
	defaultLimit: number;
	min: number;
	max: number;
	/** True when CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS is set and wins. */
	envOverride: boolean;
}

type Env = Record<string, string | undefined>;

export function getToolOutputSettingsView(
	settingsDir = resolveToolOutputSettingsDir(),
	env: Env = process.env,
): ToolOutputSettingsView {
	const fromEnv = Number(env.CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS);
	const envOverride = Number.isFinite(fromEnv) && fromEnv > 0;
	return {
		limit: envOverride
			? fromEnv
			: (readSavedToolResultChars(settingsDir) ?? DEFAULT_TOOL_RESULT_CHARS),
		defaultLimit: DEFAULT_TOOL_RESULT_CHARS,
		min: MIN_TOOL_RESULT_CHARS,
		max: MAX_TOOL_RESULT_CHARS,
		envOverride,
	};
}

export function setToolOutputSettings(
	args: Record<string, unknown> | undefined,
	settingsDir = resolveToolOutputSettingsDir(),
	env: Env = process.env,
): ToolOutputSettingsView {
	const raw = args?.limit;
	if (raw !== null && typeof raw !== "number") {
		throw new Error("limit must be a number or null");
	}
	if (!settingsDir) throw new Error("No settings folder is available.");
	saveToolResultChars(settingsDir, raw);
	return getToolOutputSettingsView(settingsDir, env);
}
