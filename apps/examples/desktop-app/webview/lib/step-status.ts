import { normalizeDisplayValue } from "@/components/views/chat/messages/tool-summaries";

/**
 * Plain step labels for the run strip while a tool call is the last thing in
 * the transcript, plus three event-gated lines for completed command calls.
 * Everything here reads the tool call itself (name, input, result); there are
 * no timers and no events of its own. Real runtime detail (Stopping, the
 * provider retry countdown, the starting label) always wins over these in
 * the caller, and none of this runs in approval, error, done or stop.
 */

const STEP_LABELS: Record<string, string> = {
	read_files: "Reading files",
	editor: "Editing files",
	apply_patch: "Editing files",
	run_commands: "Running a command",
	search_codebase: "Searching the code",
	search_web: "Searching the web",
	fetch_web_content: "Fetching a web page",
};

/** The fallback for any tool name this table does not know. */
export const UNKNOWN_STEP_LABEL = "Running a tool";

export function stepLabelForTool(toolName: string | undefined): string {
	const name = (toolName ?? "").toLowerCase();
	return STEP_LABELS[name] ?? UNKNOWN_STEP_LABEL;
}

export const SPY_LINES = {
	history: "Checking commit history. The past has paperwork.",
	branch: "Branch created. Best to keep things compartmentalized.",
	tests: "Tests passed. The alibi holds.",
} as const;

export type SpyLineKey = keyof typeof SPY_LINES;

// Anything that chains, pipes, redirects, substitutes or spans lines is not a
// single plain command, so it never earns a line.
const COMPOUND = /[|&;<>`$(){}\n\r]/;
const REF = "[A-Za-z0-9_][A-Za-z0-9_./-]*";
const HISTORY = /^git\s+(?:log|show|blame)(?:\s|$)/;
const BRANCH = new RegExp(
	String.raw`^git\s+(?:(?:switch\s+-c|checkout\s+-b)\s+${REF}(?:\s+${REF})?|branch\s+${REF})$`,
);
const TESTS = [
	/^(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test(?:\s|$)/,
	/^(?:npx\s+|bunx\s+)?(?:vitest|jest)(?:\s|$)/,
	/^(?:python3?\s+-m\s+)?pytest(?:\s|$)/,
	/^cargo\s+test(?:\s|$)/,
	/^go\s+test(?:\s|$)/,
];

export function classifyCommand(command: string): SpyLineKey | null {
	const text = command.trim();
	if (!text || COMPOUND.test(text)) return null;
	if (HISTORY.test(text)) return "history";
	if (BRANCH.test(text)) return "branch";
	if (TESTS.some((pattern) => pattern.test(text))) return "tests";
	return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** The one command of a single-command `run_commands` input, else null. */
function singleCommand(input: unknown): string | null {
	const commands = asRecord(normalizeDisplayValue(input))?.commands;
	const list = Array.isArray(commands) ? commands : null;
	if (!list || list.length !== 1) return null;
	const entry = list[0];
	if (typeof entry === "string") return entry;
	const command = asRecord(entry)?.command;
	return typeof command === "string" ? command : null;
}

/**
 * True only when the result is exactly one command record that reports
 * `success: true` and no error. The tool sets that only when the process
 * exited with code 0; a non-zero exit, a signal, a timeout and a failure to
 * start all come back as `success: false` with an `error`.
 */
function exitedZero(result: unknown): boolean {
	const normalized = normalizeDisplayValue(result);
	const records = Array.isArray(normalized) ? normalized : [normalized];
	if (records.length !== 1) return false;
	const record = asRecord(records[0]);
	return record?.success === true && !record.error;
}

/**
 * The spy line this one tool call would earn, or null. Commit history reads
 * from the moment the call starts; branch and test lines wait for a confirmed
 * exit 0 and are never shown before it.
 */
export function spyLineKeyForToolCall(call: {
	toolName: string | undefined;
	input: unknown;
	result: unknown;
	isError?: boolean;
}): SpyLineKey | null {
	if ((call.toolName ?? "").toLowerCase() !== "run_commands") return null;
	const command = singleCommand(call.input);
	if (command === null) return null;
	const key = classifyCommand(command);
	if (key === null || call.isError) return null;
	if (key === "history") return call.result == null || exitedZero(call.result) ? key : null;
	return exitedZero(call.result) ? key : null;
}

/**
 * Walk one run's tool calls in order and return the line the LAST call may
 * show. A line shows at most once per run, and never straight after another
 * spy line, so the strip cannot run two quips back to back.
 */
export function pickSpyLine(keys: readonly (SpyLineKey | null)[]): string | null {
	const seen = new Set<SpyLineKey>();
	let previousShown = false;
	let last: SpyLineKey | null = null;
	for (const key of keys) {
		const shown = key !== null && !seen.has(key) && !previousShown;
		if (shown && key) seen.add(key);
		previousShown = shown;
		last = shown ? key : null;
	}
	return last ? SPY_LINES[last] : null;
}
