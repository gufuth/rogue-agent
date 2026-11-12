/**
 * Wave 15, item 3 (A3): the Routing screen's "Automatic retry" switch.
 *
 * The desktop app writes `<data dir>/settings/engine-retry.json`
 * (`{ "enabled": true | false }`); the engine reads it at the start of every
 * request, so the change reaches a separate engine process and a chat that is
 * already running. A missing or unreadable file means "no choice made", and
 * the host option or ROGUE_PROVIDER_ERROR_RETRY decide, as before.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveClineDataDir } from "@cline/shared/storage";

export const ENGINE_RETRY_SETTINGS_FILE = "engine-retry.json";

export function readEngineRetrySetting(
	settingsDir?: string,
): boolean | undefined {
	try {
		const dir = settingsDir ?? join(resolveClineDataDir(), "settings");
		const parsed = JSON.parse(
			readFileSync(join(dir, ENGINE_RETRY_SETTINGS_FILE), "utf8").replace(
				/^﻿/,
				"",
			),
		) as { enabled?: unknown };
		return typeof parsed.enabled === "boolean" ? parsed.enabled : undefined;
	} catch {
		return undefined;
	}
}
