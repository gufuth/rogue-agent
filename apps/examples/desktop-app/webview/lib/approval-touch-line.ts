import { describeCommandAsk, FALLBACK_ASK } from "@/lib/command-plain";

/**
 * The plain line shown above a tool approval ("This will delete D:\\old and
 * everything inside it"). It reads the request text only: it never touches the
 * disk and never claims a command is safe. A command it does not recognise
 * gets a neutral line, so the card never reads as "nothing happens".
 */

export type TouchInput = {
	toolName: string;
	input?: unknown;
	/** Used to say "inside the project" or "outside the project". */
	workspaceRoot?: string;
};

export function words(command: string): string[][] {
	const steps: string[][] = [];
	let current: string[] = [];
	let word = "";
	let has = false;
	let quote: string | null = null;
	const endWord = () => {
		if (has) current.push(word);
		word = "";
		has = false;
	};
	const endStep = () => {
		endWord();
		if (current.length) steps.push(current);
		current = [];
	};
	for (const ch of command) {
		if (quote) {
			if (ch === quote) quote = null;
			else word += ch;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
			has = true;
		} else if (";|&\n\r".includes(ch)) {
			endStep();
		} else if (ch === " " || ch === "\t") {
			endWord();
		} else {
			word += ch;
			has = true;
		}
	}
	endStep();
	return steps;
}

const DELETE = new Set(["rm", "rmdir", "rd", "del", "erase", "remove-item", "ri"]);
const MOVE = new Set(["mv", "move", "move-item", "mi", "ren", "rename", "rename-item", "rni"]);
const COPY = new Set(["cp", "copy", "copy-item", "cpi", "xcopy", "robocopy"]);

function baseName(word: string): string {
	return word
		.replace(/^.*[\\/]/, "")
		.toLowerCase()
		.replace(/\.(exe|cmd|bat)$/, "");
}

/**
 * A word that is script code rather than a path: a variable, a sub-expression,
 * a cmdlet used inside parentheses (Join-Path), a splat or a block.
 */
function looksLikeCode(token: string): boolean {
	return /[$()@{}`]|^join-path$|^split-path$|^resolve-path$/i.test(token);
}

/**
 * The plain paths a command names. Script fragments (variables, Join-Path
 * pieces) are left out and counted in `unknown`, so the sentence never prints
 * raw tokens. Comma lists ("a, b") become separate paths.
 */
function pathArgs(args: string[]): string[] {
	return cleanPathArgs(args).paths;
}

function cleanPathArgs(args: string[]): { paths: string[]; unknown: number } {
	const raw: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		const low = arg.toLowerCase();
		if (/^-(path|literalpath)$/.test(low) && args[i + 1]) {
			raw.push(args[++i] as string);
		} else if (/^-(include|exclude|filter|erroraction|ea)$/.test(low)) {
			i++;
		} else if (arg.startsWith("-") || /^\/[a-z](:.*)?$/i.test(arg)) {
			continue;
		} else {
			raw.push(arg);
		}
	}
	const paths: string[] = [];
	let unknown = 0;
	for (const token of raw.flatMap((r) => r.split(","))) {
		const t = token.trim();
		if (!t) continue;
		if (!looksLikeCode(t)) {
			paths.push(t);
			continue;
		}
		// "verify.mjs')," left over from a Join-Path: keep the bare file name.
		const bare = t.replace(/^[(,\s]+|[),\s]+$/g, "");
		if (/^[\w.-]+\.\w+$/.test(bare)) paths.push(bare);
		else unknown++;
	}
	return { paths, unknown };
}

const listPaths = (paths: string[], workspaceRoot?: string): string =>
	paths.length <= 3
		? paths.map((p) => where(p, workspaceRoot)).join(", ")
		: `${paths.length} items (${paths
				.slice(0, 2)
				.map((p) => where(p, workspaceRoot))
				.join(", ")} and more)`;

function isOutside(path: string, workspaceRoot?: string): boolean | undefined {
	if (!workspaceRoot) return undefined;
	const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
	const root = norm(workspaceRoot);
	const p = norm(path);
	const absolute = /^([a-z]:|\/|~|\$|%)/.test(p);
	if (/(^|\/)\.\.(\/|$)/.test(p)) return true;
	if (!absolute) return false;
	return !(p === root || p.startsWith(`${root}/`));
}

function where(path: string, workspaceRoot?: string): string {
	const outside = isOutside(path, workspaceRoot);
	if (outside === true) return `${path} (outside this project)`;
	return path;
}

function describeStep(step: string[], workspaceRoot?: string): string | undefined {
	const name = baseName(step[0] as string);
	const args = step.slice(1);
	if (DELETE.has(name)) {
		const { paths, unknown } = cleanPathArgs(args);
		if (paths.length === 0) {
			return unknown > 0
				? "This will delete files. The command works out which ones as it runs."
				: "This will delete files.";
		}
		const recursive = args.some((a) =>
			/^(-[a-z]*r[a-z]*|--recursive|-recurse|\/s)$/i.test(a),
		);
		const list = listPaths(paths, workspaceRoot);
		const extra = unknown > 0 ? " The folder is worked out as the command runs." : "";
		return recursive
			? `This will delete ${list} and everything inside it.${extra}`
			: `This will delete ${list}.${extra}`;
	}
	if (MOVE.has(name)) {
		const paths = pathArgs(args);
		if (paths.length >= 2) {
			return `This will move or rename ${where(paths[0] as string, workspaceRoot)} to ${where(paths[1] as string, workspaceRoot)}.`;
		}
		return "This will move or rename files.";
	}
	if (COPY.has(name)) {
		const paths = pathArgs(args);
		if (paths.length >= 2) {
			return `This will copy ${paths[0]} to ${where(paths[paths.length - 1] as string, workspaceRoot)}, replacing files that are already there.`;
		}
		return "This will copy files.";
	}
	if (name === "git") {
		const sub = args.find((a) => !a.startsWith("-"));
		if (sub === "push") return "This will send commits to a remote server.";
		if (sub === "reset" && args.includes("--hard")) {
			return "This will throw away uncommitted changes in the project.";
		}
		if (sub === "clean") return "This will delete files git does not track.";
		if (sub === "checkout" || sub === "restore") {
			return "This may overwrite changes in the project.";
		}
	}
	if (["curl", "wget", "invoke-webrequest", "iwr", "invoke-restmethod", "irm"].includes(name)) {
		return "This will talk to a website.";
	}
	if (["npm", "pnpm", "yarn", "bun", "pip", "pip3", "winget", "choco"].includes(name)) {
		const sub = args.find((a) => !a.startsWith("-"));
		if (sub && ["install", "i", "add", "uninstall", "remove", "upgrade", "update"].includes(sub)) {
			return "This will install or remove software.";
		}
	}
	return undefined;
}

export function commandsFrom(input: unknown): string[] {
	if (typeof input === "string") return [input];
	if (Array.isArray(input)) return input.flatMap(commandsFrom);
	if (input && typeof input === "object") {
		const record = input as Record<string, unknown>;
		for (const key of ["commands", "command", "cmd"]) {
			if (record[key] !== undefined) {
				const base = commandsFrom(record[key]);
				const args = record.args;
				if (key === "command" && Array.isArray(args) && base.length === 1) {
					return [`${base[0]} ${args.map(String).join(" ")}`];
				}
				return base;
			}
		}
	}
	return [];
}

// ---------------------------------------------------------------------------
// The memory tool ("remember") asks in plain words: "Save this note?" with the
// note itself, never the raw tool name.
// ---------------------------------------------------------------------------

const REMEMBER = "remember";

function rememberParts(input: unknown): { action: string; note: string } {
	const record =
		input && typeof input === "object" ? (input as Record<string, unknown>) : {};
	const clip = (s: string) => (s.length > 120 ? `${s.slice(0, 117).trimEnd()}...` : s);
	return {
		action: String(record.action ?? ""),
		note: clip(String(record.noteText ?? record.text ?? "").replace(/\s+/g, " ").trim()),
	};
}

function rememberQuestion(input: unknown): string {
	const { action, note } = rememberParts(input);
	if (action === "forget") return note ? `Forget this note? "${note}"` : "Forget a note?";
	if (action === "change") return note ? `Change a note to "${note}"?` : "Change a note?";
	return note ? `Save this note? "${note}"` : "Save a note?";
}

/** Button words for the two main answers. Other tools keep the standard ones. */
export function approvalButtonLabels(
	toolName: string,
	input?: unknown,
): { approve: string; reject: string } {
	if (toolName === REMEMBER) {
		const { action } = rememberParts(input);
		return { approve: action === "forget" ? "Forget it" : "Save", reject: "Skip" };
	}
	return { approve: "Yes, do it", reject: "Don't do it" };
}

/** One plain sentence (or a few) about what the request will touch. */
export function describeApprovalTouch(request: TouchInput): string {
	const { toolName, input, workspaceRoot } = request;
	const record =
		input && typeof input === "object" ? (input as Record<string, unknown>) : {};
	if (toolName === REMEMBER) {
		return "Rogue Agent asks because it read a file or web page earlier in this chat. Notes stay on this PC, and you can see, edit or delete them in Settings > Memory.";
	}
	if (toolName === "run_commands") {
		const lines: string[] = [];
		for (const command of commandsFrom(input)) {
			for (const step of words(command)) {
				const line = describeStep(step, workspaceRoot);
				if (line && !lines.includes(line)) lines.push(line);
			}
		}
		return lines.length > 0
			? lines.join(" ")
			: "This will run a command on your computer. Check the text below before you approve.";
	}
	if (toolName === "editor") {
		const path = String(record.path ?? record.file_path ?? record.filePath ?? "");
		const command = String(record.command ?? "");
		if (path) {
			const target = where(path, workspaceRoot);
			if (command === "create") return `This will create or replace ${target}.`;
			return `This will change ${target}.`;
		}
		return "This will change a file.";
	}
	if (toolName === "apply_patch") {
		const patch =
			typeof input === "string"
				? input
				: String(record.input ?? record.patch ?? record.diff ?? "");
		const files = [...patch.matchAll(/^\*\*\* (Add|Update|Delete) File:\s*(.+?)\s*$/gm)].map(
			(m) => ({ kind: m[1] as string, path: m[2] as string }),
		);
		if (files.length === 0) return "This will change files.";
		const verb = (kind: string) =>
			kind === "Add" ? "create" : kind === "Delete" ? "delete" : "change";
		return `This will ${files
			.slice(0, 4)
			.map((f) => `${verb(f.kind)} ${where(f.path, workspaceRoot)}`)
			.join(", ")}${files.length > 4 ? ` and ${files.length - 4} more` : ""}.`;
	}
	return `This will use the tool "${toolName}". Check the details below before you approve.`;
}

// ---------------------------------------------------------------------------
// The question on the approval card: "Allow Rogue Agent to delete 2 files in
// your ra-test folder?" Same inputs and the same honesty as the touch line.
// ---------------------------------------------------------------------------

const lastName = (path: string): string =>
	path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The folder a path sits in, else the project folder, else null. */
function parentFolder(path: string, workspaceRoot?: string): string | null {
	const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
	if (parts.length > 1) return parts[parts.length - 2] as string;
	return workspaceRoot ? lastName(workspaceRoot) : null;
}

const hasExtension = (path: string): boolean => /\.[A-Za-z0-9]{1,8}$/.test(lastName(path));

function targetPhrase(verb: string, paths: string[], recursive: boolean, workspaceRoot?: string): string {
	if (paths.length === 0) return `${verb} files`;
	const first = paths[0] as string;
	if (paths.length === 1) {
		const name = lastName(first);
		if (/[*?]/.test(name)) return `${verb} files matching ${name}`;
		const folder = parentFolder(first, workspaceRoot);
		if (hasExtension(first) && !recursive) {
			return `${verb} ${name}${folder ? ` in your ${folder} folder` : ""}`;
		}
		return `${verb} the ${name} folder${recursive ? " and everything inside it" : ""}`;
	}
	const folders = new Set(paths.map((p) => parentFolder(p, workspaceRoot) ?? ""));
	const folder = folders.size === 1 ? [...folders][0] : "";
	const noun = paths.every(hasExtension) ? "files" : "items";
	return `${verb} ${paths.length} ${noun}${folder ? ` in your ${folder} folder` : ""}`;
}

function verbPhrase(request: TouchInput): string {
	const { toolName, input, workspaceRoot } = request;
	const record =
		input && typeof input === "object" ? (input as Record<string, unknown>) : {};
	if (toolName === "run_commands") {
		const commands = commandsFrom(input);
		for (const command of commands) {
			for (const step of words(command)) {
				const name = baseName(step[0] as string);
				const args = step.slice(1);
				if (DELETE.has(name)) {
					const { paths } = cleanPathArgs(args);
					const recursive = args.some((a) =>
						/^(-[a-z]*r[a-z]*|--recursive|-recurse|\/s)$/i.test(a),
					);
					return targetPhrase("delete", paths, recursive, workspaceRoot);
				}
				if (MOVE.has(name)) {
					const paths = pathArgs(args);
					return targetPhrase("move or rename", paths.slice(0, 1), false, workspaceRoot);
				}
				if (COPY.has(name)) {
					const paths = pathArgs(args);
					return targetPhrase("copy", paths.slice(0, 1), false, workspaceRoot);
				}
				if (name === "git" && args.find((a) => !a.startsWith("-")) === "push") {
					return "send your commits to a remote server";
				}
			}
		}
		const asks: string[] = [];
		for (const command of commands) {
			const ask = describeCommandAsk(command);
			if (!asks.includes(ask)) asks.push(ask);
		}
		if (asks.length === 0) return FALLBACK_ASK;
		if (asks.length === 1) return asks[0] as string;
		if (asks.includes(FALLBACK_ASK)) return "run some commands on your computer";
		return `${asks[0]} and ${asks[1]}${asks.length > 2 ? " and more" : ""}`;
	}
	if (toolName === "editor") {
		const path = String(record.path ?? record.file_path ?? record.filePath ?? "");
		if (path) {
			return `${String(record.command ?? "") === "create" ? "create or replace" : "change"} ${lastName(path)}`;
		}
		return "change a file";
	}
	if (toolName === "apply_patch") {
		const patch =
			typeof input === "string"
				? input
				: String(record.input ?? record.patch ?? record.diff ?? "");
		const files = [...patch.matchAll(/^\*\*\* (Add|Update|Delete) File:\s*(.+?)\s*$/gm)].map(
			(m) => ({ kind: m[1] as string, path: m[2] as string }),
		);
		if (files.length === 0) return "change some files";
		const verb = (kind: string) =>
			kind === "Add" ? "create" : kind === "Delete" ? "delete" : "change";
		const named = files.slice(0, 3).map((f) => `${verb(f.kind)} ${lastName(f.path)}`);
		return `${named.join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""}`;
	}
	if (toolName.startsWith("mcp__") || toolName.includes("__")) {
		const parts = toolName.replace(/^mcp__/, "").split("__").filter(Boolean);
		const human = parts.map((p) => p.replace(/[_-]+/g, " ")).join(": ");
		return `use ${human || toolName}`;
	}
	return "use the tool \"" + toolName + "\"";
}

/** "Allow Rogue Agent to delete 2 files in your ra-test folder?" */
export function describeApprovalQuestion(request: TouchInput): string {
	if (request.toolName === REMEMBER) return rememberQuestion(request.input);
	return `Allow Rogue Agent to ${verbPhrase(request)}?`;
}

/**
 * The model's own reason, only when it supplied one in the request. Never made
 * up: no reason field means no "Why:" line.
 */
export function approvalReason(input: unknown): string | null {
	const record = input && typeof input === "object" && !Array.isArray(input)
		? (input as Record<string, unknown>)
		: null;
	if (!record) return null;
	for (const key of ["reason", "explanation", "description", "why", "purpose"]) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) {
			const flat = value.replace(/\s+/g, " ").trim();
			return flat.length > 140 ? `${flat.slice(0, 137).trimEnd()}...` : flat;
		}
	}
	return null;
}
