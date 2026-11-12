import { existsSync, statSync } from "node:fs";
import { win32 } from "node:path";

/**
 * Launch planning for stdio MCP servers.
 *
 * Spawning with `shell: true` on Windows hands every argument to cmd.exe, which
 * treats `& | ^ % ( ) < > !` as syntax, so a configured argument (or an expanded
 * plugin path) can run extra commands. Instead, real executables are started
 * directly with their arguments untouched. Only `.cmd` / `.bat` launchers (for
 * example `npx.cmd`) need cmd.exe, and for those the command line is built here
 * with tested escaping rather than left to a shell.
 *
 * Everything in this file is pure (file checks are injectable) so the escaping
 * can be tested on any operating system.
 */

export interface StdioSpawnPlan {
	file: string;
	args: string[];
	/** Set only for the cmd.exe launcher, whose command line is already escaped. */
	windowsVerbatimArguments?: true;
}

export interface PlanStdioSpawnOptions {
	platform?: NodeJS.Platform;
	/** Environment used for PATH / PATHEXT lookup. Defaults to process.env. */
	env?: Record<string, string | undefined>;
	/** Override for the cmd.exe path. Defaults to ComSpec, then "cmd.exe". */
	comSpec?: string;
	fileExists?: (path: string) => boolean;
}

/** Characters cmd.exe gives meaning to, even after argv-style quoting. */
const CMD_META_CHARACTERS = /[()%!^"<>&|]/g;
/** Arguments with any of these are always quoted, so a .cmd shim re-reading `%*` keeps them literal. */
const NEEDS_QUOTING = /[\s"&|<>^%()!,;=]/;

/**
 * Quote one argument for the Windows C runtime argv rules (the rules a child
 * program uses to split its command line), additionally forcing quotes around
 * anything cmd.exe would treat specially.
 */
export function quoteWindowsArgument(argument: string): string {
	if (argument !== "" && !NEEDS_QUOTING.test(argument)) {
		return argument;
	}
	let out = '"';
	let backslashes = 0;
	for (const char of argument) {
		if (char === "\\") {
			backslashes += 1;
			continue;
		}
		if (char === '"') {
			out += `${"\\".repeat(backslashes * 2 + 1)}"`;
			backslashes = 0;
			continue;
		}
		out += `${"\\".repeat(backslashes)}${char}`;
		backslashes = 0;
	}
	return `${out}${"\\".repeat(backslashes * 2)}"`;
}

/** Escape every cmd.exe metacharacter with a caret so none is left bare. */
export function escapeCmdMetaCharacters(text: string): string {
	return text.replace(CMD_META_CHARACTERS, "^$&");
}

/**
 * The inner command line for `cmd.exe /d /s /c "<line>"`: the launcher path and
 * each argument quoted for argv, then caret-escaped for cmd.exe.
 */
export function buildCmdExeCommandLine(
	launcher: string,
	args: readonly string[],
): string {
	return [launcher, ...args]
		.map((part) => escapeCmdMetaCharacters(quoteWindowsArgument(part)))
		.join(" ");
}

function getEnvValue(
	env: Record<string, string | undefined>,
	name: string,
): string | undefined {
	const wanted = name.toLowerCase();
	for (const [key, value] of Object.entries(env)) {
		if (key.toLowerCase() === wanted && typeof value === "string") {
			return value;
		}
	}
	return undefined;
}

function stripOuterQuotes(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

/** Split a single command string into literal tokens (double quotes only, no expansion). */
function splitCommandString(command: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let inQuotes = false;
	let hasToken = false;
	for (const char of command) {
		if (char === '"') {
			inQuotes = !inQuotes;
			hasToken = true;
			continue;
		}
		if (!inQuotes && /\s/.test(char)) {
			if (hasToken) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			continue;
		}
		current += char;
		hasToken = true;
	}
	if (hasToken) {
		tokens.push(current);
	}
	return tokens;
}

function defaultFileExists(path: string): boolean {
	try {
		return existsSync(path) && statSync(path).isFile();
	} catch {
		return false;
	}
}

function resolveWindowsExecutable(
	name: string,
	env: Record<string, string | undefined>,
	fileExists: (path: string) => boolean,
): string | undefined {
	const pathExt = (getEnvValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
		.split(";")
		.map((ext) => ext.trim().toLowerCase())
		.filter(Boolean);
	const hasKnownExtension = pathExt.includes(win32.extname(name).toLowerCase());
	const hasDirectory = /[\\/]/.test(name) || win32.isAbsolute(name);
	const directories = hasDirectory
		? [""]
		: (getEnvValue(env, "PATH") ?? "")
				.split(";")
				.map(stripOuterQuotes)
				.filter(Boolean);
	for (const directory of directories) {
		const base = directory ? win32.join(directory, name) : name;
		// A name with no executable extension (npm ships both `npx` and
		// `npx.cmd`) only matches with an extension added, never as-is.
		const candidates = hasKnownExtension
			? [base]
			: pathExt.map((ext) => `${base}${ext}`);
		for (const candidate of candidates) {
			if (fileExists(candidate)) {
				return candidate;
			}
		}
	}
	return undefined;
}

/**
 * Decide how to start a stdio MCP server. Returns the file and argument list to
 * pass to `spawn` (never with a shell).
 */
export function planStdioSpawn(
	command: string,
	args: readonly string[],
	options: PlanStdioSpawnOptions = {},
): StdioSpawnPlan {
	const platform = options.platform ?? process.platform;
	if (platform !== "win32") {
		return { file: command, args: [...args] };
	}
	const env = options.env ?? process.env;
	const fileExists = options.fileExists ?? defaultFileExists;

	// Configs written for the old shell launch quote the path ("C:\Program
	// Files\...") or hold a whole command line in `command`. Accept both as
	// literal tokens; nothing here is interpreted by a shell.
	let file = stripOuterQuotes(command);
	let finalArgs = [...args];
	let resolved = resolveWindowsExecutable(file, env, fileExists);
	if (!resolved && /\s/.test(file)) {
		const [head, ...rest] = splitCommandString(file);
		if (head) {
			const headResolved = resolveWindowsExecutable(head, env, fileExists);
			if (headResolved) {
				resolved = headResolved;
				file = head;
				finalArgs = [...rest, ...args];
			}
		}
	}
	if (!resolved) {
		return { file, args: finalArgs };
	}

	const extension = win32.extname(resolved).toLowerCase();
	if (extension === ".cmd" || extension === ".bat") {
		const comSpec = options.comSpec ?? getEnvValue(env, "ComSpec") ?? "cmd.exe";
		return {
			file: comSpec,
			args: [
				"/d",
				"/s",
				"/c",
				`"${buildCmdExeCommandLine(resolved, finalArgs)}"`,
			],
			windowsVerbatimArguments: true,
		};
	}
	return { file: resolved, args: finalArgs };
}
