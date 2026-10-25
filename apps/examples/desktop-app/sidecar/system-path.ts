import { execFile } from "node:child_process";
import { appendMissingPathEntries, windowsSystemPathEntries } from "@cline/shared";

type Env = Record<string, string | undefined>;

/** Pulls the Path value out of `reg query <key> /v Path` output. */
export function parseRegistryPathOutput(output: string): string | undefined {
	const match = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(output);
	return match?.[1] || undefined;
}

/** Expands %NAME% references using `env` (case-insensitive); unknown names are left as written. */
export function expandPercentVariables(value: string, env: Env): string {
	const lookup = new Map(
		Object.entries(env).map(([key, val]) => [key.toUpperCase(), val ?? ""]),
	);
	return value.replace(/%([^%]+)%/g, (whole, name: string) =>
		lookup.has(name.toUpperCase()) ? (lookup.get(name.toUpperCase()) as string) : whole,
	);
}

function runReg(regExe: string, key: string): Promise<string> {
	return new Promise((resolve) => {
		execFile(
			regExe,
			["query", key, "/v", "Path"],
			{ timeout: 5_000, windowsHide: true, maxBuffer: 1024 * 1024 },
			(error, stdout) => resolve(error ? "" : String(stdout)),
		);
	});
}

/**
 * Windows launchers (shortcuts, other apps, scheduled tasks) often pass a
 * trimmed PATH. Append what is missing from the Machine and User PATH in the
 * registry so python, git and node resolve the way they do in a normal
 * terminal, then guarantee System32 and the PowerShell directory. Existing
 * entries keep their order. Best effort: a failed registry read still leaves
 * the system directories in place. No-op off Windows.
 */
export async function restoreWindowsPath(
	env: Env = process.env,
	platform: NodeJS.Platform = process.platform,
	readRegistry: (key: string) => Promise<string> = (key) =>
		runReg(`${env.SystemRoot ?? "C:\\Windows"}\\System32\\reg.exe`, key),
): Promise<{ changed: boolean }> {
	if (platform !== "win32") return { changed: false };
	const keys = [
		"HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
		"HKCU\\Environment",
	];
	const extra: string[] = [];
	for (const key of keys) {
		const raw = parseRegistryPathOutput(await readRegistry(key));
		if (raw) extra.push(...expandPercentVariables(raw, env).split(";").filter(Boolean));
	}
	extra.push(...windowsSystemPathEntries(env));
	const next = appendMissingPathEntries(env, extra, platform);
	if (next === env) return { changed: false };
	const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
	const nextKey = Object.keys(next).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
	env[pathKey] = next[nextKey];
	return { changed: true };
}
