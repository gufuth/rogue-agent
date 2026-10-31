import { join } from "node:path";
import {
	type AccessMode,
	readAccessMode,
	resolveClineDataDir,
	saveAccessMode,
} from "@cline/core";

/**
 * Settings > General > Access. "full" (the default) lets the agent reach local
 * and private network addresses and run PowerShell the way the owner could;
 * "guarded" brings the limits back. The tools read the same file on every
 * call, so a change applies to the next action.
 */

type Env = Record<string, string | undefined>;

export interface AccessSettingsView {
	mode: AccessMode;
	/** True when ROGUE_ACCESS_MODE is set and wins over the saved choice. */
	envOverride: boolean;
}

export function resolveAccessSettingsDir(): string {
	return join(resolveClineDataDir(), "settings");
}

export function getAccessSettingsView(
	settingsDir = resolveAccessSettingsDir(),
	env: Env = process.env,
): AccessSettingsView {
	const forced = env.ROGUE_ACCESS_MODE?.trim().toLowerCase();
	return {
		mode: readAccessMode(settingsDir, env),
		envOverride: forced === "full" || forced === "guarded",
	};
}

export function setAccessSettings(
	args: Record<string, unknown> | undefined,
	settingsDir = resolveAccessSettingsDir(),
	env: Env = process.env,
): AccessSettingsView {
	const mode = args?.mode;
	if (mode !== "full" && mode !== "guarded") {
		throw new Error("Choose full or guarded.");
	}
	saveAccessMode(settingsDir, mode);
	return getAccessSettingsView(settingsDir, env);
}
