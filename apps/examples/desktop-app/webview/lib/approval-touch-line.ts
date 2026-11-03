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

function words(command: string): string[][] {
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

function pathArgs(args: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		const low = arg.toLowerCase();
		if (/^-(path|literalpath)$/.test(low) && args[i + 1]) {
			out.push(args[++i] as string);
		} else if (/^-(include|exclude|filter|erroraction|ea)$/.test(low)) {
			i++;
		} else if (arg.startsWith("-") || /^\/[a-z](:.*)?$/i.test(arg)) {
			continue;
		} else {
			out.push(arg);
		}
	}
	return out;
}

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
		const paths = pathArgs(args);
		if (paths.length === 0) return "This will delete files.";
		const recursive = args.some((a) =>
			/^(-[a-z]*r[a-z]*|--recursive|-recurse|\/s)$/i.test(a),
		);
		const list = paths.map((p) => where(p, workspaceRoot)).join(", ");
		return recursive
			? `This will delete ${list} and everything inside it.`
			: `This will delete ${list}.`;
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

function commandsFrom(input: unknown): string[] {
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

/** One plain sentence (or a few) about what the request will touch. */
export function describeApprovalTouch(request: TouchInput): string {
	const { toolName, input, workspaceRoot } = request;
	const record =
		input && typeof input === "object" ? (input as Record<string, unknown>) : {};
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
