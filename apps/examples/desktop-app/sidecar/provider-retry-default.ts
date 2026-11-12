import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveClineDataDir } from "@cline/core";

/**
 * Rogue Agent keeps the engine's own provider-error retry off by default
 * (wave 13): a rate limit or outage must not quietly send extra requests.
 * The SDK engine reads ROGUE_PROVIDER_ERROR_RETRY; a value already set stays.
 */
export function applyProviderRetryDefault(
	env: NodeJS.ProcessEnv = process.env,
): void {
	if (env.ROGUE_PROVIDER_ERROR_RETRY === undefined) {
		env.ROGUE_PROVIDER_ERROR_RETRY = "0";
	}
}

/**
 * Wave 15 (A3): the Routing screen's "Automatic retry" switch, passed on live.
 * The engine runs in a separate process, so a change to this process's
 * environment never reached it. The switch is written to a settings file
 * (`engine-retry.json`) that the engine reads at the start of every request.
 */
export function setEngineRetry(
	args: Record<string, unknown> | undefined,
	settingsDir: string = join(resolveClineDataDir(), "settings"),
): { enabled: boolean } {
	const enabled = args?.enabled;
	if (typeof enabled !== "boolean") {
		throw new Error("enabled must be true or false.");
	}
	const path = join(settingsDir, "engine-retry.json");
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ enabled })}
`, "utf8");
	renameSync(temp, path);
	return { enabled };
}
