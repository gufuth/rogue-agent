/**
 * Web search settings store.
 *
 * Lets a person choose the web search provider in the app instead of with
 * environment variables. Two things are stored in the app's settings folder
 * (`<data dir>/settings`):
 *
 *  - `web-search.json`: `{ provider, searxngUrl }`. Not secret.
 *  - `brave-search-api-key.txt`: the Brave Search API key. On Windows under
 *    Bun it is written as `dpapi:v1:<ciphertext>` (current-user DPAPI, the same
 *    protection provider keys get); elsewhere it is written as plain text with
 *    owner-only permissions. A plain text key someone saved by hand still works.
 *
 * The search executor reads both on every search, so a change applies to the
 * next search without a restart. Environment variables still win. No function
 * here returns, logs or echoes the key.
 */

import {
	chmodSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { protectSecret } from "../../../services/storage/secret-store";
import type { WebSearchProvider } from "./web-search";

export const WEB_SEARCH_SETTINGS_FILE = "web-search.json";
/** Same file name the executor has always read (see web-search.ts). */
export const BRAVE_KEY_FILE = "brave-search-api-key.txt";

export interface WebSearchSettings {
	/** null = no choice saved: the executor picks (Brave if a key exists, else free). */
	provider: WebSearchProvider | null;
	searxngUrl: string | null;
}

export interface WebSearchSettingsView extends WebSearchSettings {
	/** Whether a Brave key is available. The key itself is never returned. */
	keySet: boolean;
	/** Which values an environment variable currently overrides. */
	envOverrides: { provider: boolean; searxngUrl: boolean; key: boolean };
}

const PROVIDERS: ReadonlySet<string> = new Set([
	"duckduckgo",
	"brave-api",
	"searxng",
	"openrouter",
]);

function cleanText(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function readWebSearchSettings(
	settingsDir: string | undefined,
): WebSearchSettings {
	if (!settingsDir) return { provider: null, searxngUrl: null };
	try {
		const parsed = JSON.parse(
			readFileSync(join(settingsDir, WEB_SEARCH_SETTINGS_FILE), "utf8").replace(
				/^﻿/,
				"",
			),
		) as Record<string, unknown>;
		const provider = cleanText(parsed.provider);
		return {
			provider: provider && PROVIDERS.has(provider) ? (provider as WebSearchProvider) : null,
			searxngUrl: cleanText(parsed.searxngUrl),
		};
	} catch {
		return { provider: null, searxngUrl: null };
	}
}

function writeAtomic(path: string, text: string, mode: number): void {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, text, { encoding: "utf8", mode });
	renameSync(temp, path);
	try {
		chmodSync(path, mode);
	} catch {
		// Windows ignores POSIX modes; DPAPI covers the key there.
	}
}

/** Plain-words check of a SearXNG address. Returns the cleaned address. */
export function validateSearxngUrl(value: string): string {
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		throw new Error(
			"That does not look like a web address. Use the full address, for example http://localhost:8080.",
		);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("The SearXNG address must start with http:// or https://.");
	}
	return url.toString().replace(/\/$/, "");
}

export interface SaveWebSearchSettingsInput {
	provider: WebSearchProvider;
	searxngUrl?: string | null;
	/** A new key to save. Omit to keep the saved one. */
	braveApiKey?: string | null;
	/** Remove the saved key. */
	clearBraveKey?: boolean;
}

/**
 * Validates and saves the choice. `keyAlreadySet` says whether a key exists
 * (saved or from the environment) so choosing Brave without one is refused in
 * plain words. Returns the settings that were stored; never the key.
 */
export function saveWebSearchSettings(
	settingsDir: string,
	input: SaveWebSearchSettingsInput,
	keyAlreadySet: boolean,
): WebSearchSettings {
	if (!PROVIDERS.has(input.provider)) {
		throw new Error("Choose one of the search options.");
	}
	const newKey = cleanText(input.braveApiKey);
	if (newKey && /\s/.test(newKey)) {
		throw new Error("A Brave key has no spaces. Paste it again without extra text.");
	}
	const keyAfter = input.clearBraveKey ? Boolean(newKey) : Boolean(newKey) || keyAlreadySet;
	let searxngUrl: string | null = null;
	const typedUrl = cleanText(input.searxngUrl);
	if (typedUrl) searxngUrl = validateSearxngUrl(typedUrl);
	if (input.provider === "searxng" && !searxngUrl) {
		throw new Error("Type the address of your SearXNG server first.");
	}
	if (input.provider === "brave-api" && !keyAfter) {
		throw new Error("Paste a Brave Search API key first, or choose the free option.");
	}

	// Validation is done; now write. Key first so a failure there leaves the old choice.
	const keyPath = join(settingsDir, BRAVE_KEY_FILE);
	if (newKey) {
		writeAtomic(keyPath, `${protectSecret(newKey)}\n`, 0o600);
	} else if (input.clearBraveKey) {
		rmSync(keyPath, { force: true });
	}
	const settings: WebSearchSettings = { provider: input.provider, searxngUrl };
	writeAtomic(
		join(settingsDir, WEB_SEARCH_SETTINGS_FILE),
		`${JSON.stringify(settings, null, "\t")}\n`,
		0o600,
	);
	return settings;
}
