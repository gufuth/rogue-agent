type Env = Record<string, string | undefined>;

/** Locates the PATH key in an env object; Windows spells it `Path` as often as `PATH`. */
function findPathKey(env: Env): string {
	return Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
}

/**
 * Directories every Windows shell tool needs, derived from SystemRoot. The
 * agent shell defaults to bare `powershell`, which only resolves when
 * `WindowsPowerShell\v1.0` is on PATH. A launcher with a trimmed environment
 * (a shortcut, a scheduled task, another app's child process) leaves it off.
 */
export function windowsSystemPathEntries(env: Env = process.env): string[] {
	const root = (env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? "C:\\Windows")
		.trim()
		.replace(/[\\/]+$/, "");
	return [
		`${root}\\System32`,
		root,
		`${root}\\System32\\Wbem`,
		`${root}\\System32\\WindowsPowerShell\\v1.0`,
	];
}

function normalizeEntry(entry: string): string {
	return entry.trim().replace(/[\\/]+$/, "").toLowerCase();
}

/**
 * Returns a copy of `env` whose PATH also contains `extra` entries it lacks
 * (case-insensitive, trailing separators ignored). Existing entries keep their
 * order and win; missing ones are appended. Never removes anything.
 */
export function appendMissingPathEntries<T extends Env>(
	env: T,
	extra: readonly string[],
	platform: NodeJS.Platform = process.platform,
): T {
	const key = findPathKey(env);
	const separator = platform === "win32" ? ";" : ":";
	const current = env[key] ?? "";
	const seen = new Set(
		current.split(separator).filter(Boolean).map(normalizeEntry),
	);
	const additions: string[] = [];
	for (const entry of extra) {
		const normalized = normalizeEntry(entry);
		if (!normalized || seen.has(normalized)) continue;
		seen.add(normalized);
		additions.push(entry.trim());
	}
	if (additions.length === 0) return env;
	const base = current.replace(new RegExp(`${separator}+$`), "");
	return {
		...env,
		[key]: base ? `${base}${separator}${additions.join(separator)}` : additions.join(separator),
	};
}

/** On Windows, makes sure System32 and the PowerShell directory are on PATH. No-op elsewhere. */
export function withWindowsSystemPath<T extends Env>(
	env: T,
	platform: NodeJS.Platform = process.platform,
): T {
	if (platform !== "win32") return env;
	return appendMissingPathEntries(env, windowsSystemPathEntries(env), platform);
}

/** Mutating variant for the process env, applied once at startup. */
export function ensureWindowsSystemPath(
	env: Env = process.env,
	platform: NodeJS.Platform = process.platform,
): boolean {
	if (platform !== "win32") return false;
	const next = withWindowsSystemPath(env, platform);
	if (next === env) return false;
	const key = findPathKey(env);
	env[key] = next[key];
	return true;
}
