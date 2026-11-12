import { normalizeDisplayValue } from "@/components/views/chat/messages/tool-summaries";

/**
 * Plain step labels for the run strip while a tool call is the last thing in
 * the transcript, plus the small readers of a tool call that status-flavor.ts
 * builds on. Real runtime detail (Stopping, the provider retry countdown, the
 * starting label) always wins over these in the caller, and none of this runs
 * in approval, error, done or stop.
 */

const STEP_LABELS: Record<string, string> = {
	read_files: "Reading files",
	editor: "Editing files",
	apply_patch: "Editing files",
	run_commands: "Running a command",
	search_codebase: "Searching the project's files",
	search_web: "Searching the web",
	fetch_web_content: "Fetching a web page",
	set_plan: "Planning the work",
	update_stage: "Updating the plan",
	web_search: "Searching the web",
	skills: "Loading a skill",
	ask_question: "Asking you a question",
	submit_and_exit: "Wrapping up",
};

/** The fallback for any tool name this table does not know. */
export const UNKNOWN_STEP_LABEL = "Working on it";

export function stepLabelForTool(toolName: string | undefined): string {
	const name = (toolName ?? "").toLowerCase();
	return STEP_LABELS[name] ?? UNKNOWN_STEP_LABEL;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** The one command of a single-command `run_commands` input, else null. */
export function singleCommand(input: unknown): string | null {
	const commands = asRecord(normalizeDisplayValue(input))?.commands;
	const list = Array.isArray(commands) ? commands : null;
	if (!list || list.length !== 1) return null;
	const entry = list[0];
	if (typeof entry === "string") return entry;
	const record = asRecord(entry);
	const command = record?.command;
	if (typeof command !== "string") return null;
	// A structured entry runs `command` with `args` as argv. Join them so the
	// classifier sees every flag; an argument that is not one plain token
	// (spaces, quotes, empty) makes the call unclassifiable.
	const args = record?.args;
	if (args == null) return command;
	if (!Array.isArray(args)) return null;
	const tokens: string[] = [];
	for (const arg of args) {
		if (typeof arg !== "string" || !/^[^\s"'`]+$/.test(arg)) return null;
		tokens.push(arg);
	}
	return [command, ...tokens].join(" ");
}

/**
 * True only when the result is exactly one command record that reports
 * `success: true` and no error. The tool sets that only when the process
 * exited with code 0; a non-zero exit, a signal, a timeout and a failure to
 * start all come back as `success: false` with an `error`.
 */
export function exitedZero(result: unknown): boolean {
	const normalized = normalizeDisplayValue(result);
	const records = Array.isArray(normalized) ? normalized : [normalized];
	if (records.length !== 1) return false;
	const record = asRecord(records[0]);
	return record?.success === true && !record.error;
}
