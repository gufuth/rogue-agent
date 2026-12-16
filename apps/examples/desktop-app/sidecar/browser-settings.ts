import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveClineDataDir } from "@cline/core";

/**
 * Settings > General > Browser. Two facts the user needs: is their own Chrome
 * switched on for Rogue Agent, and can the agent's separate browser data be
 * erased. Never reads or touches the user's Chrome profile contents; it only
 * checks whether Chrome has published its remote debugging port file.
 */

type Env = Record<string, string | undefined>;

export interface BrowserSettingsView {
	/** Chrome is running with remote debugging turned on (the one-time switch). */
	chromeReady: boolean;
	/** Rogue Agent's own browser has saved data (sign-ins, cookies). */
	ownProfileExists: boolean;
	/** Wave 14: the exact folder Clear browser data erases, shown on the screen. */
	ownProfilePath: string;
}

export function chromeUserDataDir(env: Env = process.env): string {
	const fromEnv = env.ROGUE_CHROME_USER_DATA?.trim();
	if (fromEnv) return fromEnv;
	return join(env.LOCALAPPDATA ?? join(tmpdir(), ".."), "Google", "Chrome", "User Data");
}

export function ownProfileDir(): string {
	return join(resolveClineDataDir(), "browser-profile");
}

export function getBrowserSettingsView(
	env: Env = process.env,
	profileDir: string = ownProfileDir(),
): BrowserSettingsView {
	let chromeReady = false;
	try {
		const lines = readFileSync(join(chromeUserDataDir(env), "DevToolsActivePort"), "utf8").split(/\r?\n/);
		chromeReady = /^\d+$/.test(lines[0]?.trim() ?? "");
	} catch {
		// Chrome is closed or the switch is off
	}
	return {
		chromeReady,
		ownProfileExists: existsSync(profileDir),
		ownProfilePath: profileDir,
	};
}

/** Erases Rogue Agent's own browser data. The user's Chrome is never touched. */
export function clearBrowserData(
	env: Env = process.env,
	profileDir: string = ownProfileDir(),
): BrowserSettingsView {
	if (existsSync(profileDir)) rmSync(profileDir, { recursive: true, force: true });
	return getBrowserSettingsView(env, profileDir);
}

/** Erases only cache folders inside Rogue Agent's browser profile, keeping cookies and logins intact. */
export function clearBrowserCache(
	env: Env = process.env,
	profileDir: string = ownProfileDir(),
): BrowserSettingsView {
	const cacheDirs = [
		join(profileDir, "Default", "Cache"),
		join(profileDir, "Default", "Code Cache"),
		join(profileDir, "component_crx_cache"),
		join(profileDir, "ProvenanceData"),
	];
	for (const dir of cacheDirs) {
		if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
	}
	return getBrowserSettingsView(env, profileDir);
}
