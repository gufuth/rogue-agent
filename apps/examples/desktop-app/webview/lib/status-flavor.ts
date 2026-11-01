import { normalizeDisplayValue } from "@/components/views/chat/messages/tool-summaries";
import { asRecord, exitedZero, singleCommand } from "./step-status";

/**
 * Character lines for the run strip. A line has two halves: the factual half
 * goes in the status detail (inside the live region, so screen readers get the
 * fact) and the quip half goes in a separate aria-hidden line under it. Every
 * line is earned by one observed tool call and is classified from an exact
 * allowlist; a miss just leaves the plain step label. The quip half is then
 * paced by lib/flavor-pacing.ts. Nothing here runs in approval, error,
 * listening, Stopping, a provider retry or the reasoning count-up; the caller
 * enforces that.
 *
 * Cut in copy decisions v3: S28, S30, S38 (build warnings), S40 (stale
 * branches). S31/S32 are tickets only.
 */

export const FLAVORS = {
	recon: {
		id: "S24-01",
		factual: "Mapping the codebase.",
		quip: "A little reconnaissance.",
	},
	history: {
		id: "S25-01",
		factual: "Checking commit history.",
		quip: "The past has paperwork.",
	},
	branch: {
		id: "S26-01",
		factual: "Branch created.",
		quip: "Best to keep things compartmentalized.",
	},
	diff: {
		id: "S27-01",
		factual: "Reviewing the diff.",
		quip: "Two stories to reconcile.",
	},
	tests: {
		id: "S29-01",
		factual: "Tests passed.",
		quip: "The alibi holds.",
	},
	restored: {
		id: "S33-01",
		factual: "Connection restored.",
		quip: "The line is clear again.",
	},
	unused: {
		id: "S34-01",
		factual: "Reviewing unused code.",
		quip: "Some of it has tenure.",
	},
	todo: {
		id: "S35-01",
		factual: "Reading the TODOs.",
		quip: "Optimism, in writing.",
	},
	deps: {
		id: "S36-01",
		factual: "Mapping dependencies.",
		quip: "Everyone owes somebody.",
	},
	logs: {
		id: "S37-01",
		factual: "Reading the logs.",
		quip: "At least somebody kept notes.",
	},
	notes: {
		id: "S39-01",
		factual: "Drafting release notes.",
		quip: "The official version of events.",
	},
	compare: {
		id: "S41-01",
		factual: "Comparing versions.",
		quip: "Memory is a poor witness.",
	},
	done: {
		id: "S09-04",
		factual: "The result is above.",
		quip: "You have the last word.",
	},
} as const;

export type FlavorKey = keyof typeof FLAVORS;
export type Flavor = (typeof FLAVORS)[FlavorKey];

/** The plain fact for a test command that exited 0 without proof tests ran. */
export const TESTS_FINISHED_FACT = "Tests finished, no failures reported.";

/** A flavor line is never longer than this, so it stays on one line. */
export const FLAVOR_MAX_CHARS = 90;

/**
 * What one tool call earned. `quip` is null when only the plain fact may
 * show. `phase` says when the line is true: "inspection" lines describe a
 * call that is still running and die when it ends; "result" lines describe a
 * confirmed result.
 */
export type EarnedLine = {
	key: FlavorKey;
	id: string;
	factual: string;
	quip: string | null;
	phase: "inspection" | "result";
};

// Anything that chains, pipes, redirects, substitutes or spans lines is not a
// single plain command, so it never earns a line.
const COMPOUND = /[|&;<>`$(){}\n\r]/;
const LINE_BREAK = /[\n\r]/;
const REF = "[A-Za-z0-9_][A-Za-z0-9_./-]*";
// A plain argument; a token that starts with "-" is a flag, never a path.
const PATH_ARG = String.raw`[A-Za-z0-9_./\\:@][A-Za-z0-9_./\\:@-]*`;
const FLAG = String.raw`--?[A-Za-z][A-Za-z0-9-]*(?:=[A-Za-z0-9_.,-]+)?`;
const SP = "[ \\t]+";

// S24: only an explicit directory map. ls/dir are ordinary first moves.
const RECON = [
	new RegExp(
		String.raw`^tree(?:${SP}(?:-[A-Za-z]+|\d+|${PATH_ARG}))*$`,
	),
	new RegExp(
		String.raw`^find${SP}${PATH_ARG}(?:${SP}-(?:max|min)depth${SP}\d+)*${SP}-type${SP}d(?:${SP}-(?:max|min)depth${SP}\d+)*$`,
	),
];
const HISTORY = /^git[ \t]+(?:log|show|blame)(?:[ \t]|$)/;
const BRANCH = new RegExp(
	String.raw`^git${SP}(?:(?:switch${SP}-c|checkout${SP}-b)${SP}${REF}(?:${SP}${REF})?|branch${SP}${REF})$`,
);
const DIFF = /^git[ \t]+diff(?:[ \t]|$)/;
const TESTS = [
	/^(?:bun|npm|pnpm|yarn)[ \t]+(?:run[ \t]+)?test(?:[ \t]|$)/,
	/^(?:npx[ \t]+|bunx[ \t]+)?(?:vitest|jest)(?:[ \t]|$)/,
	/^(?:python3?[ \t]+-m[ \t]+)?pytest(?:[ \t]|$)/,
	/^cargo[ \t]+test(?:[ \t]|$)/,
	/^go[ \t]+test(?:[ \t]|$)/,
];
// Flags and subcommands that exit 0 without running a single test.
const TEST_NO_RUN_FLAGS = new Set([
	"--listTests",
	"--clearCache",
	"--showConfig",
	"--co",
	"--collect-only",
	"--version",
	"-V",
	"--help",
	"-h",
	"--no-run",
	"--list",
	"-list",
	"--passWithNoTests",
	"--if-present",
	"--fixtures",
	"--markers",
	"--watch",
	"--watchAll",
]);
const VITEST_NO_RUN_SUBCOMMANDS = new Set([
	"list",
	"bench",
	"typecheck",
	"watch",
	"dev",
]);
const UNUSED = /^(?:(?:npx|bunx)[ \t]+)?(?:knip|ts-prune|depcheck|vulture)(?:[ \t]|$)/;
// S36: only commands that list installed packages.
const DEPS_COMMAND = new RegExp(
	String.raw`^(?:npm${SP}ls|bun${SP}pm${SP}ls|pip3?${SP}list)(?:${SP}${FLAG})*$`,
);
// rg/grep for the TODO family. An alternation bar is allowed only inside a
// matched quote pair; an unquoted bar is a real shell pipe and falls through
// to the compound check. Only short flags and a few named long flags.
const TODO_TOKEN = String.raw`(?:TODO|FIXME|HACK|XXX)`;
const TODO_FLAGS = String.raw`(?:-[A-Za-z]+|--(?:line-number|ignore-case|count|files-with-matches|no-heading|hidden|recursive))`;
const TODO = new RegExp(
	String.raw`^(?:rg|grep)(?:${SP}${TODO_FLAGS})*${SP}(?:(["'])${TODO_TOKEN}(?:\|${TODO_TOKEN})*\1|${TODO_TOKEN})(?:${SP}${PATH_ARG})*$`,
);

const LOG_FILE = /(?:\.log$|(?:^|[/\\])logs[/\\])/i;
const NOTES_FILE = /(?:^|[/\\])(?:RELEASE[_-]?NOTES|CHANGELOG)(?:\.[A-Za-z]+)?$/i;
// Files that may hold secrets never earn a line of any kind.
const SECRET_FILE = /(?:^|[/\\])(?:\.npmrc|\.env[^/\\]*|[^/\\]*\.pem)$/i;
/** A path that looks like a test file or a test folder. */
export const TEST_FILE =
	/(?:(?:^|[/\\])(?:__tests__|tests?|specs?)[/\\]|\.(?:test|spec)\.[A-Za-z0-9]+$|_test\.(?:go|py|rs)$|(?:^|[/\\])test_[^/\\]+\.py$)/i;

function toolName(call: { toolName: string | undefined }): string {
	return (call.toolName ?? "").toLowerCase();
}

/**
 * S27 vs S41. Working-tree or staged diffs are "diff"; two refs, a range
 * (A..B, A...B) or two files (--no-index) are "compare"; a single ref other
 * than HEAD (worktree vs another branch) is ambiguous and earns nothing.
 * Paths after "--" never count as versions.
 */
function diffKind(command: string): "diff" | "compare" | null {
	const tokens = command.trim().split(/[ \t]+/).slice(2);
	const positional: string[] = [];
	let noIndex = false;
	for (const token of tokens) {
		if (token === "--") break;
		if (token.startsWith("--output")) return null;
		if (token === "--no-index") {
			noIndex = true;
			continue;
		}
		if (token.startsWith("-")) continue;
		positional.push(token);
	}
	if (noIndex) return positional.length === 2 ? "compare" : null;
	if (positional.length === 0) return "diff";
	if (positional.length === 1) {
		const [only] = positional;
		if (/^[A-Za-z0-9_][\w./~^@-]*?\.\.\.?[A-Za-z0-9_~^@][\w./~^@-]*$/.test(only)) {
			return "compare";
		}
		return only === "HEAD" ? "diff" : null;
	}
	return positional.length === 2 ? "compare" : null;
}

function testCommandRunsTests(command: string): boolean {
	const tokens = command.trim().split(/[ \t]+/);
	if (tokens.some((token) => TEST_NO_RUN_FLAGS.has(token.split("=")[0]))) {
		return false;
	}
	const runner = tokens.findIndex((token) => token === "vitest");
	if (runner >= 0 && VITEST_NO_RUN_SUBCOMMANDS.has(tokens[runner + 1] ?? "")) {
		return false;
	}
	// `go test -c` compiles the test binary without running it.
	if (tokens[0] === "go" && tokens.includes("-c")) return false;
	return true;
}

/** Which line a plain shell command would earn, ignoring its outcome. */
export function classifyFlavorCommand(command: string): FlavorKey | null {
	const text = command.trim();
	if (!text || LINE_BREAK.test(text)) return null;
	if (TODO.test(text)) return "todo";
	if (COMPOUND.test(text)) return null;
	if (HISTORY.test(text)) return text.includes("--output") ? null : "history";
	if (BRANCH.test(text)) return "branch";
	if (DIFF.test(text)) return diffKind(text);
	if (TESTS.some((pattern) => pattern.test(text))) {
		return testCommandRunsTests(text) ? "tests" : null;
	}
	if (UNUSED.test(text)) return "unused";
	if (DEPS_COMMAND.test(text)) return "deps";
	if (RECON.some((pattern) => pattern.test(text))) return "recon";
	return null;
}

// Only these keys name files; everything else (exclude globs, file_text,
// old_text, new_text) is ignored.
const PATH_KEYS = new Set(["path", "paths", "file", "files", "file_path", "file_paths"]);

function collectPaths(value: unknown, out: string[], depth = 0): void {
	if (depth > 4 || value == null) return;
	if (typeof value === "string") {
		out.push(value);
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectPaths(item, out, depth + 1);
		return;
	}
	const record = asRecord(value);
	if (!record) return;
	for (const [key, inner] of Object.entries(record)) {
		if (PATH_KEYS.has(key)) collectPaths(inner, out, depth + 1);
	}
}

/** The files a file tool call names (read_files, editor, apply_patch). */
export function targetPaths(toolNameValue: string, input: unknown): string[] {
	const normalized = normalizeDisplayValue(input);
	const paths: string[] = [];
	if (toolNameValue === "apply_patch") {
		const record = asRecord(normalized);
		const body =
			typeof normalized === "string"
				? normalized
				: typeof record?.input === "string"
					? record.input
					: typeof record?.patch === "string"
						? record.patch
						: "";
		for (const match of body.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)) {
			paths.push(match[1].trim());
		}
		return paths;
	}
	const record = asRecord(normalized);
	// Defensive: an editor "view" is a read, never a write.
	if (toolNameValue === "editor" && record?.command === "view") return [];
	if (Array.isArray(normalized)) collectPaths(normalized, paths);
	else if (record) collectPaths(record, paths);
	return paths;
}

/**
 * True only for a finished, successful result: present, and every record
 * reports `success: true` with no error. A bare string (a denial such as
 * "User rejected", an error message) is not a success, and a missing result
 * (still running or awaiting approval) is not one yet.
 */
export function succeeded(result: unknown): boolean {
	if (result == null) return false;
	const normalized = normalizeDisplayValue(result);
	const records = Array.isArray(normalized) ? normalized : [normalized];
	if (records.length === 0) return false;
	return records.every((entry) => {
		const record = asRecord(entry);
		return record !== null && record.success === true && !record.error;
	});
}

/** True when a run_commands result reports a failure. */
export function reportsFailure(result: unknown): boolean {
	if (result == null) return false;
	const normalized = normalizeDisplayValue(result);
	const records = Array.isArray(normalized) ? normalized : [normalized];
	return records.some((entry) => {
		const record = asRecord(entry);
		return record !== null && (record.success === false || Boolean(record.error));
	});
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/**
 * Positive proof that at least one test ran and passed: a pass count above
 * zero (jest, vitest, pytest, cargo, bun, mocha) or a Go "ok pkg 0.1s" line
 * that is not "[no tests to run]". Any non-zero failure count is not proof.
 */
export function testsRanEvidence(output: string): boolean {
	const text = output.replace(ANSI, "");
	if (/\b[1-9]\d*\s+(?:tests?\s+)?fail(?:ed|ing|ures?)?\b/i.test(text)) {
		return false;
	}
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (/\[no tests? to run\]|no test files|no tests? (?:found|ran)/i.test(line)) {
			continue;
		}
		if (/\b[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing|pass)\b/i.test(line)) {
			return true;
		}
		if (/^ok\s+\S+\s+[\d.]+s\b/.test(line)) return true;
	}
	return false;
}

function commandOutput(result: unknown): string {
	const normalized = normalizeDisplayValue(result);
	const records = Array.isArray(normalized) ? normalized : [normalized];
	const record = asRecord(records[0]);
	return typeof record?.result === "string" ? record.result : "";
}

function line(key: FlavorKey, phase: EarnedLine["phase"]): EarnedLine {
	const flavor = FLAVORS[key];
	return { key, id: flavor.id, factual: flavor.factual, quip: flavor.quip, phase };
}

export type ToolCallContext = {
	/** A test file was edited at any point in this session (S29 alibi). */
	testFilesEdited?: boolean;
	/** This is the first run seen in this workspace (S24). */
	firstRunInWorkspace?: boolean;
};

/** The line this one tool call earns, or null. */
export function earnedLineForToolCall(
	call: {
		toolName: string | undefined;
		input: unknown;
		result: unknown;
		isError?: boolean;
	},
	context: ToolCallContext = {},
): EarnedLine | null {
	if (call.isError) return null;
	const name = toolName(call);
	if (name === "run_commands") {
		const command = singleCommand(call.input);
		if (command === null) return null;
		const key = classifyFlavorCommand(command);
		if (key === null) return null;
		switch (key) {
			case "recon":
			case "history":
			case "diff":
			case "compare":
			case "unused":
			case "todo":
			case "deps":
				// Inspections show only while the call runs.
				if (key === "recon" && !context.firstRunInWorkspace) return null;
				return call.result == null ? line(key, "inspection") : null;
			case "branch":
				return exitedZero(call.result) ? line(key, "result") : null;
			case "tests": {
				if (!exitedZero(call.result)) return null;
				if (!testsRanEvidence(commandOutput(call.result))) {
					return {
						key,
						id: FLAVORS.tests.id,
						factual: TESTS_FINISHED_FACT,
						quip: null,
						phase: "result",
					};
				}
				const earned = line(key, "result");
				return context.testFilesEdited ? { ...earned, quip: null } : earned;
			}
			default:
				return null;
		}
	}
	if (name === "read_files" || name === "editor" || name === "apply_patch") {
		const paths = targetPaths(name, call.input);
		if (paths.length === 0) return null;
		if (paths.some((path) => SECRET_FILE.test(path))) return null;
		if (name === "read_files") {
			// Reading a log is an inspection: only while the read runs.
			if (call.result != null) return null;
			return paths.some((path) => LOG_FILE.test(path))
				? line("logs", "inspection")
				: null;
		}
		// S39: only a successful write to the release notes.
		if (!succeeded(call.result)) return null;
		return paths.some((path) => NOTES_FILE.test(path))
			? line("notes", "result")
			: null;
	}
	return null;
}

/** True when this tool call edits (or tries to edit) a test file. */
export function editsTestFile(call: {
	toolName: string | undefined;
	input: unknown;
}): boolean {
	const name = toolName(call);
	if (name !== "editor" && name !== "apply_patch") return false;
	return targetPaths(name, call.input).some((path) => TEST_FILE.test(path));
}

/** Guard for the one-line, 90-character rule on the quip half. */
export function flavorFits(flavor: Flavor): boolean {
	return flavor.quip.length <= FLAVOR_MAX_CHARS;
}
