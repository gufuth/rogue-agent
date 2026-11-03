/**
 * Real-path check for recursive deletes (survey row S1, Cline #14864).
 *
 * The text rules in protected-paths.ts only see what the command says. A
 * command that says `rm -rf build` can still wipe a drive when `build` is a
 * junction or symlink, when an earlier `cd` moved the shell, when a variable
 * expands to nothing, or when `..` climbs out of the project. This module
 * works out where each recursive delete really lands: it splits the command
 * into steps, follows `cd`, expands variables, resolves relative paths against
 * the working folder, and asks the file system for the real path (links and
 * junctions followed) before judging it.
 *
 * Like the rest of the approval floor it does not parse shell languages. It
 * reads plain words and quotes, and when a target cannot be worked out (a
 * variable it cannot fill, a command substitution) the answer is "ask", never
 * "safe". A pass here is never a claim that a command is safe.
 */

import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import * as nodePath from "node:path";

export type DeleteVerdict =
	| { kind: "block"; reason: string }
	| { kind: "ask"; reason: string };

export interface DeleteTarget {
	/** The word as typed. */
	raw: string;
	/** Absolute path before following links, or undefined when it cannot be worked out. */
	resolved?: string;
	/** Absolute path after following links and junctions. */
	real?: string;
	/** The word used a `*` or `?` pattern; `resolved` is the folder it applies to. */
	wildcard: boolean;
	/** The word holds a variable or substitution that could not be filled in. */
	dynamic: boolean;
	/** The path itself is a link or junction. */
	isLink: boolean;
}

export interface DeleteContext {
	cwd: string;
	env?: NodeJS.ProcessEnv;
	home?: string;
}

const IS_WINDOWS = process.platform === "win32";

function norm(p: string): string {
	const n = nodePath.normalize(p).replace(/[\\/]+$/, "");
	const out = n === "" ? nodePath.parse(p).root : n;
	return IS_WINDOWS ? out.toLowerCase() : out;
}

function sameOrInside(child: string, parent: string): boolean {
	const c = norm(child);
	const p = norm(parent);
	if (c === p) return true;
	const sep = IS_WINDOWS ? "\\" : "/";
	return c.startsWith(p.endsWith(sep) ? p : p + sep);
}

// ---------------------------------------------------------------------------
// Splitting a command into steps and words
// ---------------------------------------------------------------------------

/** Split on ; && || | & and newlines outside quotes, and each step into words. */
export function splitSteps(command: string): string[][] {
	const steps: string[][] = [];
	let words: string[] = [];
	let word = "";
	let quote: '"' | "'" | null = null;
	let hasWord = false;
	const pushWord = () => {
		if (hasWord) words.push(word);
		word = "";
		hasWord = false;
	};
	const pushStep = () => {
		pushWord();
		if (words.length > 0) steps.push(words);
		words = [];
	};
	for (let i = 0; i < command.length; i++) {
		const ch = command[i] as string;
		if (quote) {
			if (ch === quote) quote = null;
			else word += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			hasWord = true;
			continue;
		}
		if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "\r") {
			pushStep();
			continue;
		}
		if (ch === " " || ch === "\t") {
			pushWord();
			continue;
		}
		word += ch;
		hasWord = true;
	}
	pushStep();
	return steps;
}

const CD_NAMES = new Set(["cd", "chdir", "set-location", "sl", "pushd"]);
const DELETE_NAMES = new Set([
	"rm",
	"rmdir",
	"rd",
	"del",
	"erase",
	"remove-item",
	"ri",
]);
// PowerShell parameters that take a value we should not mistake for a path.
const VALUED_PARAMS = new Set([
	"include",
	"exclude",
	"filter",
	"erroraction",
	"ea",
	"credential",
	"stream",
	"warningaction",
	"wa",
]);
const PATH_PARAMS = new Set(["path", "literalpath", "lp"]);

function commandName(word: string): string {
	const base = word.replace(/^.*[\\/]/, "").toLowerCase();
	return base.replace(/\.(exe|cmd|bat)$/, "");
}

function stripMarkers(word: string): string {
	return word.replace(/^[({]+/, "").replace(/[)}]+$/, "");
}

/** Variables and substitutions we expand. Anything left over is "dynamic". */
function expandWord(
	word: string,
	env: NodeJS.ProcessEnv,
	home: string,
): { text: string; dynamic: boolean } {
	let text = word;
	if (text === "~" || /^~[\\/]/.test(text)) text = home + text.slice(1);
	const lookup = (name: string): string | undefined => {
		const direct = env[name];
		if (direct !== undefined) return direct;
		const upper = name.toUpperCase();
		for (const key of Object.keys(env)) {
			if (key.toUpperCase() === upper) return env[key];
		}
		if (upper === "HOME" || upper === "USERPROFILE") return home;
		return undefined;
	};
	let dynamic = false;
	text = text
		.replace(/%([^%\s]+)%/g, (whole, name: string) => {
			const value = lookup(name);
			if (value === undefined) {
				dynamic = true;
				return whole;
			}
			return value;
		})
		.replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (whole, name: string) => {
			const value = lookup(name);
			if (value === undefined) {
				dynamic = true;
				return whole;
			}
			return value;
		})
		.replace(
			/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
			(whole, a: string | undefined, b: string | undefined) => {
				const name = (a ?? b) as string;
				const value = lookup(name);
				if (value === undefined) {
					dynamic = true;
					return whole;
				}
				return value;
			},
		);
	if (/[`]|\$\(|\$\{|\$[A-Za-z_]|%[^%\s]+%|@\(/.test(text)) dynamic = true;
	return { text, dynamic };
}

// ---------------------------------------------------------------------------
// Finding recursive-delete steps
// ---------------------------------------------------------------------------

interface DeleteStep {
	targetWords: string[];
	cwd: string;
}

function recursiveDeleteFrom(
	name: string,
	args: string[],
): string[] | undefined {
	let recursive = false;
	const targets: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = stripMarkers(args[i] as string);
		if (arg === "") continue;
		const lower = arg.toLowerCase();
		if (name === "rm") {
			if (lower === "--recursive" || /^-[a-z]*r[a-z]*$/i.test(arg)) {
				recursive = true;
				continue;
			}
		}
		if (/^-r(ecurse)?(:\$?true)?$/i.test(arg) || lower === "/s") {
			recursive = true;
			continue;
		}
		if (arg.startsWith("-")) {
			const param = lower.replace(/^-+/, "").replace(/:.*/, "");
			if (PATH_PARAMS.has(param) && i + 1 < args.length) {
				targets.push(args[++i] as string);
			} else if (VALUED_PARAMS.has(param) && !lower.includes(":")) {
				i++;
			}
			continue;
		}
		// cmd switches such as /q /f /a:h are not paths; unix paths like /tmp are.
		if (/^\/[a-z](?::.*)?$/i.test(arg)) continue;
		targets.push(arg);
	}
	return recursive ? targets : undefined;
}

function robocopyMirrorTarget(args: string[]): string | undefined {
	const flags = args.filter((a) => a.startsWith("/")).map((a) => a.toLowerCase());
	if (!flags.includes("/mir") && !flags.includes("/purge")) return undefined;
	const paths = args.filter((a) => !a.startsWith("/") && !a.startsWith("-"));
	return paths[1];
}

export function findDeleteSteps(
	command: string,
	ctx: Required<DeleteContext>,
): DeleteStep[] {
	const found: DeleteStep[] = [];
	let cwd = ctx.cwd;
	for (const words of splitSteps(command)) {
		const name = commandName(words[0] as string);
		const args = words.slice(1);
		if (CD_NAMES.has(name)) {
			let target: string | undefined;
			for (let i = 0; i < args.length; i++) {
				const a = args[i] as string;
				const low = a.toLowerCase();
				if (low === "/d") continue;
				if (a.startsWith("-")) {
					if (PATH_PARAMS.has(low.replace(/^-+/, "")) && i + 1 < args.length) {
						target = args[++i];
					}
					continue;
				}
				target = a;
				break;
			}
			if (target !== undefined) {
				const { text, dynamic } = expandWord(target, ctx.env, ctx.home);
				// An unknown directory change makes everything after it uncertain.
				cwd = dynamic ? "" : nodePath.resolve(cwd || ctx.cwd, text);
				if (dynamic) cwd = "\u0000unknown";
			}
			continue;
		}
		if (name === "robocopy") {
			const dest = robocopyMirrorTarget(args);
			if (dest) found.push({ targetWords: [dest], cwd });
			continue;
		}
		if (DELETE_NAMES.has(name)) {
			const targets = recursiveDeleteFrom(name, args);
			if (targets) found.push({ targetWords: targets, cwd });
		}
	}
	return found;
}

// ---------------------------------------------------------------------------
// Resolving a target to a real path
// ---------------------------------------------------------------------------

/** Real path of the nearest existing ancestor, plus whatever does not exist yet. */
function realpathLoose(p: string): string {
	let existing = p;
	const rest: string[] = [];
	for (;;) {
		try {
			const real = realpathSync.native(existing);
			return rest.length > 0 ? nodePath.join(real, ...rest.reverse()) : real;
		} catch {
			const parent = nodePath.dirname(existing);
			if (parent === existing) return p;
			rest.push(nodePath.basename(existing));
			existing = parent;
		}
	}
}

function isLinkOnDisk(p: string): boolean {
	try {
		return lstatSync(p).isSymbolicLink();
	} catch {
		return false;
	}
}

export function resolveTarget(
	raw: string,
	cwd: string,
	ctx: Required<DeleteContext>,
): DeleteTarget {
	const word = stripMarkers(raw);
	const { text, dynamic } = expandWord(word, ctx.env, ctx.home);
	if (dynamic || cwd.startsWith("\u0000")) {
		return { raw, wildcard: false, dynamic: true, isLink: false };
	}
	const wildcard = /[*?]/.test(nodePath.basename(text));
	const lexical = nodePath.resolve(cwd, wildcard ? nodePath.dirname(text) : text);
	const real = realpathLoose(lexical);
	return {
		raw,
		resolved: lexical,
		real,
		wildcard,
		dynamic: false,
		isLink: !wildcard && isLinkOnDisk(lexical),
	};
}

// ---------------------------------------------------------------------------
// Judging a real path
// ---------------------------------------------------------------------------

function criticalFolders(ctx: Required<DeleteContext>): Array<[string, string]> {
	const env = ctx.env;
	const get = (name: string) => {
		for (const key of Object.keys(env)) {
			if (key.toUpperCase() === name.toUpperCase()) return env[key];
		}
		return undefined;
	};
	const list: Array<[string | undefined, string]> = [
		[get("SystemRoot") ?? get("windir"), "the Windows folder"],
		[get("ProgramFiles"), "Program Files"],
		[get("ProgramFiles(x86)"), "Program Files (x86)"],
		[get("ProgramData"), "ProgramData"],
	];
	return list.filter((e): e is [string, string] => Boolean(e[0]));
}

const HOME_SUBFOLDERS: Array<[string, string]> = [
	["Desktop", "your Desktop"],
	["Documents", "your Documents folder"],
	["Downloads", "your Downloads folder"],
	["Pictures", "your Pictures folder"],
	["Videos", "your Videos folder"],
	["Music", "your Music folder"],
	["OneDrive", "your OneDrive folder"],
	["AppData", "your AppData folder"],
];

/**
 * What a real path is, when it is somewhere a recursive delete must never land
 * or must be confirmed first. `block` paths are refused outright.
 */
export function classifyRealPath(
	real: string,
	ctx: Required<DeleteContext>,
	wildcard: boolean,
): DeleteVerdict | undefined {
	const target = norm(real);
	const root = nodePath.parse(real).root;
	const what = wildcard ? "everything in" : "all of";
	if (target === norm(root)) {
		return { kind: "block", reason: `${what} a whole drive (${root})` };
	}
	const home = norm(ctx.home);
	if (target === home || sameOrInside(ctx.home, real)) {
		return { kind: "block", reason: `${what} your home folder` };
	}
	const usersDir = norm(nodePath.dirname(ctx.home));
	if (nodePath.dirname(real) !== real && norm(nodePath.dirname(real)) === usersDir) {
		return { kind: "block", reason: `${what} a user profile` };
	}
	for (const [folder, label] of criticalFolders(ctx)) {
		if (sameOrInside(real, folder) && (target === norm(folder) || wildcard)) {
			return { kind: "block", reason: `${what} ${label}` };
		}
		if (sameOrInside(folder, real)) {
			return { kind: "block", reason: `${what} a folder that contains ${label}` };
		}
	}
	for (const [name, label] of HOME_SUBFOLDERS) {
		const folder = nodePath.join(ctx.home, name);
		if (target === norm(folder)) {
			return { kind: "ask", reason: `${what} ${label}` };
		}
	}
	return undefined;
}

/** Judge every recursive delete in a command. Block beats ask. */
export function judgeRecursiveDeletes(
	command: string,
	context: DeleteContext,
): DeleteVerdict | undefined {
	const ctx: Required<DeleteContext> = {
		cwd: context.cwd,
		env: context.env ?? process.env,
		home: context.home ?? homedir(),
	};
	let ask: DeleteVerdict | undefined;
	for (const step of findDeleteSteps(command, ctx)) {
		for (const word of step.targetWords) {
			const target = resolveTarget(word, step.cwd, ctx);
			if (target.dynamic) {
				ask ??= {
					kind: "ask",
					reason: `a recursive delete whose target (${word}) cannot be worked out before it runs`,
				};
				continue;
			}
			const real = target.real as string;
			const verdict = classifyRealPath(real, ctx, target.wildcard);
			if (verdict) {
				const viaLink =
					target.isLink && norm(real) !== norm(target.resolved as string)
						? ` (${word} is a link that leads there)`
						: "";
				const out = { ...verdict, reason: `${verdict.reason}${viaLink}` };
				if (out.kind === "block") return out;
				ask ??= out;
				continue;
			}
			if (!target.wildcard) {
				// The project folder itself, or a folder that holds it.
				if (norm(ctx.cwd) === norm(real)) {
					ask ??= { kind: "ask", reason: "deleting the project folder itself" };
					continue;
				}
				if (sameOrInside(ctx.cwd, real)) {
					ask ??= {
						kind: "ask",
						reason: "deleting a folder that contains the project",
					};
					continue;
				}
			}
			if (target.isLink && !sameOrInside(real, ctx.cwd)) {
				ask ??= {
					kind: "ask",
					reason: `${word} is a link that leads outside the project (to ${real})`,
				};
			}
		}
	}
	return ask;
}
