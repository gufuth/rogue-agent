/**
 * Access mode.
 *
 * Rogue Agent is a personal tool: its owner is the one in control, so the
 * default is "full": the agent may reach local and private network addresses
 * (localhost, a router page, a dev server), open local files in the browser,
 * and run PowerShell the way the owner could. "guarded" brings back the
 * network and command limits for someone who wants them.
 *
 * Stored in `<data dir>/settings/access.json` as `{ "mode": "full" | "guarded" }`.
 * The environment variable ROGUE_ACCESS_MODE wins over the file. A missing or
 * unreadable file means "full".
 */

import {
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { resolveClineDataDir } from "@cline/shared/storage";

export type AccessMode = "full" | "guarded";
export const ACCESS_SETTINGS_FILE = "access.json";

function parseMode(value: unknown): AccessMode | null {
	if (typeof value !== "string") return null;
	const v = value.trim().toLowerCase();
	return v === "full" || v === "guarded" ? v : null;
}

export function defaultAccessSettingsDir(): string | undefined {
	try {
		return join(resolveClineDataDir(), "settings");
	} catch {
		return undefined;
	}
}

export function readAccessMode(
	settingsDir: string | undefined = defaultAccessSettingsDir(),
	env: Record<string, string | undefined> = typeof process === "undefined"
		? {}
		: process.env,
): AccessMode {
	const fromEnv = parseMode(env.ROGUE_ACCESS_MODE);
	if (fromEnv) return fromEnv;
	if (!settingsDir) return "full";
	try {
		const parsed = JSON.parse(
			readFileSync(join(settingsDir, ACCESS_SETTINGS_FILE), "utf8").replace(
				/^﻿/,
				"",
			),
		) as Record<string, unknown>;
		return parseMode(parsed.mode) ?? "full";
	} catch {
		return "full";
	}
}

export function isFullAccess(
	settingsDir?: string,
	env?: Record<string, string | undefined>,
): boolean {
	return readAccessMode(settingsDir, env) === "full";
}

export function saveAccessMode(settingsDir: string, mode: AccessMode): void {
	if (mode !== "full" && mode !== "guarded") {
		throw new Error("Access mode must be full or guarded.");
	}
	const path = join(settingsDir, ACCESS_SETTINGS_FILE);
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ mode }, null, "\t")}\n`, "utf8");
	renameSync(temp, path);
}
