/**
 * Plain words for a command, so the screen never has to show raw PowerShell.
 * An ordered table, first match wins; anything the table does not know gets a
 * safe fallback. This is display text only: the approval card (with its closed
 * "Show the command" toggle) stays the safety surface, and a plain phrase never
 * claims a command is harmless.
 */

type Rule = {
	test: RegExp;
	/** Past tense: what the agent did. */
	done: string;
	/** Present tense: what it is doing right now. */
	doing: string;
	/** After "Allow Rogue Agent to ...?" on the approval card. */
	ask: string;
};

type Tense = "done" | "doing" | "ask";

const LIST =
	/(?:^|[;&|(]\s*|\bpowershell(?:\.exe)?\s+(?:-\w+\s+)*["']?)(?:Get-ChildItem|gci|dir|ls)\b/i;

/**
 * Deleting is checked before everything else so a mixed command such as
 * "git status; Remove-Item ..." never reads as the harmless first half. The
 * short names (rm, del, ...) only count where a command starts, so a word
 * inside a quoted file body ('<p>del</p>') is not mistaken for a delete.
 */
const DELETE =
	/\bRemove-Item\b|(?:^|[;&|(]\s*|\bpowershell(?:\.exe)?\s+(?:-\w+\s+)*["']?)(?:ri|rm|del|erase|rmdir|rd)\s/i;

export const FALLBACK_DONE = "Ran a command";
export const FALLBACK_DOING = "Running a command";
export const FALLBACK_ASK = "run a command on your computer";

const rule = (test: RegExp, done: string, doing: string, ask: string): Rule => ({
	test,
	done,
	doing,
	ask,
});

const RULES: Rule[] = [
	rule(
		/(?=[\s\S]*\b(?:python3?|py)(?:\.exe)?\s+(?:--version|-V)\b)(?=[\s\S]*\b(?:node|npm)(?:\.exe|\.cmd)?\s+(?:--version|-v)\b)/i,
		"Checked Python and Node versions",
		"Checking Python and Node versions",
		"check the Python and Node versions",
	),
	rule(
		/\b(?:python3?|py)(?:\.exe)?\s+(?:--version|-V)\b/i,
		"Checked the Python version",
		"Checking the Python version",
		"check the Python version",
	),
	rule(
		/\b(?:node|npm)(?:\.exe|\.cmd)?\s+(?:--version|-v)\b/i,
		"Checked the Node version",
		"Checking the Node version",
		"check the Node version",
	),
	rule(
		/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add)\b|\bpip3?\s+install\b|\bwinget\s+install\b/i,
		"Installed a package",
		"Installing a package",
		"install a package",
	),
	rule(
		/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve)\b|http\.server|\bnpx\s+(?:--yes\s+)?(?:serve|http-server|live-server)\b|\blive-server\b|\bhttp-server\b/i,
		"Started a web server",
		"Starting a web server",
		"start a web server",
	),
	rule(
		/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|vitest|jest)\b|\bpytest\b|\bvitest\b|\bjest\b/i,
		"Ran the tests",
		"Running the tests",
		"run the tests",
	),
	rule(
		/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b|\btsc\b/i,
		"Built the project",
		"Building the project",
		"build the project",
	),
	rule(
		/\bgit\s+(?:status|diff|log|show)\b/i,
		"Checked what changed",
		"Checking what changed",
		"check what changed in your project",
	),
	rule(
		/\bgit\s+(?:add|commit|push)\b/i,
		"Saved changes with git",
		"Saving changes with git",
		"save changes with git",
	),
	rule(
		/\bgit\s+(?:pull|clone|checkout|merge|fetch|switch)\b/i,
		"Used git",
		"Using git",
		"use git on your project",
	),
	rule(
		/\bStart-Sleep\b|\bsleep\s+\d/i,
		"Waited a moment",
		"Waiting a moment",
		"wait a moment",
	),
	rule(/\bchrome(?:\.exe)?\b/i, "Opened Chrome", "Opening Chrome", "open Chrome"),
	rule(
		/\b(?:Start-Process|explorer(?:\.exe)?|Invoke-Item)\b|(?:^|[;&|]\s*)(?:start|ii)\s/i,
		"Opened something on your computer",
		"Opening something on your computer",
		"open something on your computer",
	),
	rule(
		/\b(?:Set-Content|Add-Content|Out-File)\b/i,
		"Wrote a file",
		"Writing a file",
		"write a file",
	),
	rule(
		/\b(?:Copy-Item|cp|copy|xcopy|robocopy)\b/i,
		"Copied files",
		"Copying files",
		"copy files",
	),
	rule(
		/\b(?:Move-Item|mv|move|Rename-Item|ren)\b/i,
		"Moved or renamed files",
		"Moving or renaming files",
		"move or rename files",
	),
	rule(
		/\b(?:New-Item|mkdir|md)\b/i,
		"Made a folder or file",
		"Making a folder or file",
		"make a folder or file",
	),
	rule(
		/\b(?:Get-Content|cat|type|Select-String|findstr|grep)\b/i,
		"Read a file",
		"Reading a file",
		"read a file",
	),
	rule(
		/\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b/i,
		"Fetched a web page",
		"Fetching a web page",
		"fetch a web page",
	),
	rule(
		/\b(?:Get-Process|tasklist|Stop-Process|taskkill)\b/i,
		"Checked running programs",
		"Checking running programs",
		"check or stop a running program",
	),
	rule(
		/\b(?:Set-Location|cd|pwd|Get-Location)\b/i,
		"Checked the current folder",
		"Checking the current folder",
		"check the current folder",
	),
];

const baseName = (path: string): string =>
	path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The folder a listing command looks at, when it names one plainly. */
function listedFolder(command: string): string | null {
	const match = command.match(/(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/])[^"';|)\r\n]*/);
	if (!match) return null;
	const name = baseName(match[0].trim().replace(/[\\/]+$/, ""));
	return name && !/[$`{}]/.test(name) ? name : null;
}

const pick = (tense: Tense, done: string, doing: string, ask: string): string =>
	tense === "done" ? done : tense === "doing" ? doing : ask;

function describeOne(command: string, tense: Tense): string {
	const c = command.trim();
	if (c && DELETE.test(c)) {
		return pick(tense, "Deleted something", "Deleting something", "delete something");
	}
	if (c && LIST.test(c)) {
		const folder = listedFolder(c);
		if (/\bDesktop\b/i.test(c) && (!folder || /^desktop$/i.test(folder))) {
			return pick(
				tense,
				"Checked your Desktop folder",
				"Checking your Desktop folder",
				"look at your Desktop folder",
			);
		}
		if (folder) {
			return pick(tense, `Looked inside ${folder}`, `Looking inside ${folder}`, `look inside ${folder}`);
		}
		return pick(tense, "Looked at a folder", "Looking at a folder", "look at a folder");
	}
	for (const r of RULES) {
		if (r.test.test(c)) return r[tense];
	}
	return pick(tense, FALLBACK_DONE, FALLBACK_DOING, FALLBACK_ASK);
}

/** One plain sentence for one command, past tense ("Checked your Desktop folder"). */
export function describeCommandPlain(command: string): string {
	return describeOne(command, "done");
}

/** Same sentence in the present tense, for a command that is still running. */
export function describeCommandPlainRunning(command: string): string {
	return describeOne(command, "doing");
}

/** The same step as a request: "start a web server" (after "Allow Rogue Agent to"). */
export function describeCommandAsk(command: string): string {
	return describeOne(command, "ask");
}

/**
 * Several commands in one call: the distinct phrases, at most two joined with
 * "and", else "Ran N steps". An unknown command never hides behind a known one,
 * so any fallback phrase makes the line say "Ran N steps".
 */
export function describeCommandsPlain(
	commands: readonly string[],
	tense: "done" | "doing" = "done",
): string {
	const list = commands.map((c) => c.trim()).filter(Boolean);
	const fallback = tense === "done" ? FALLBACK_DONE : FALLBACK_DOING;
	if (list.length === 0) return fallback;
	const phrases: string[] = [];
	for (const command of list) {
		const phrase = describeOne(command, tense);
		if (!phrases.includes(phrase)) phrases.push(phrase);
	}
	if (phrases.length === 1) return phrases[0] as string;
	if (phrases.length === 2 && !phrases.includes(fallback)) {
		const [a, b] = phrases as [string, string];
		return `${a} and ${b.charAt(0).toLowerCase()}${b.slice(1)}`;
	}
	return tense === "done" ? `Ran ${list.length} steps` : `Running ${list.length} steps`;
}

/** The raw command as a small muted hint: first line, squeezed, clipped. */
export function commandHint(command: string, max = 40): string {
	const line = (command.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
	return line.length > max ? `${line.slice(0, max - 3).trimEnd()}...` : line;
}
