import { join } from "node:path";
import {
	readBraveApiKey,
	readWebSearchSettings,
	resolveClineDataDir,
	saveWebSearchSettings,
	type WebSearchSettingsView,
} from "@cline/core";

/**
 * Settings > General > Web search. The store itself lives in the SDK (the
 * search tool reads it on every search); this is the sidecar's thin, validated
 * door for the webview. It never returns, logs or echoes the Brave key: the
 * view only says whether one is set.
 */

type Env = Record<string, string | undefined>;

export function resolveWebSearchSettingsDir(): string {
	return join(resolveClineDataDir(), "settings");
}

export function getWebSearchSettingsView(
	settingsDir = resolveWebSearchSettingsDir(),
	env: Env = process.env,
): WebSearchSettingsView {
	const saved = readWebSearchSettings(settingsDir);
	const envProvider = env.ROGUE_WEB_SEARCH_PROVIDER?.trim().toLowerCase();
	return {
		provider: saved.provider,
		searxngUrl: saved.searxngUrl,
		keySet: Boolean(readBraveApiKey(env, settingsDir)),
		envOverrides: {
			provider:
				envProvider === "duckduckgo" ||
				envProvider === "brave-api" ||
				envProvider === "searxng" || envProvider === "openrouter",
			searxngUrl: Boolean(env.ROGUE_SEARXNG_URL?.trim()),
			key: Boolean(env.ROGUE_BRAVE_SEARCH_API_KEY?.trim()),
		},
	};
}

function optionalText(value: unknown, name: string): string | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== "string") throw new Error(`${name} must be text`);
	return value;
}

/** Validates the webview's request, saves it, and returns the new view (no key). */
export function setWebSearchSettings(
	args: Record<string, unknown> | undefined,
	settingsDir = resolveWebSearchSettingsDir(),
	env: Env = process.env,
): WebSearchSettingsView {
	const provider = args?.provider;
	if (
		provider !== "duckduckgo" &&
		provider !== "brave-api" &&
		provider !== "searxng" &&
			provider !== "openrouter"
	) {
		throw new Error("Choose one of the search options.");
	}
	const clear = args?.clearBraveKey;
	if (clear !== undefined && typeof clear !== "boolean") {
		throw new Error("clearBraveKey must be true or false");
	}
	saveWebSearchSettings(
		settingsDir,
		{
			provider,
			searxngUrl: optionalText(args?.searxngUrl, "searxngUrl"),
			braveApiKey: optionalText(args?.braveApiKey, "braveApiKey"),
			clearBraveKey: clear === true,
		},
		Boolean(readBraveApiKey(env, settingsDir)),
	);
	return getWebSearchSettingsView(settingsDir, env);
}
