/**
 * Handoff package: the bounded, redacted state transfer used when another
 * model continues a session.
 *
 * The session history itself stays in Cline's session (no second copy); the
 * package is a short orientation the new model reads in the continuation
 * prompt. It carries no hidden reasoning, no secrets and no opaque
 * provider-specific fields. The new model is told to re-inspect files before
 * relying on anything here.
 */
import { redactSecrets, safeText, truncate } from "./redact";
import type { ModelRef, RoutingReason } from "./types";

export type HandoffMessage = {
	id: string;
	role: string;
	content: string;
	images?: readonly unknown[];
	meta?: {
		toolName?: string;
		toolCallId?: string;
		hookEventName?: string;
		toolOutput?: string;
	};
};

export type HandoffInput = {
	messages: readonly HandoffMessage[];
	from: ModelRef;
	to: ModelRef;
	reason: RoutingReason;
	workspaceRoot: string;
	cwd?: string;
	authority: { autoApproveTools: boolean; mode: "act" | "plan" };
	/** Whether the target model accepts images; undefined = unknown. */
	targetAcceptsImages?: boolean;
	pendingDecisions?: readonly string[];
	now?: Date;
};

export type HandoffAction = {
	id: string;
	tool: string;
	summary: string;
	/** "unknown_outcome" = started, never reported finished; verify before repeating. */
	status: "completed" | "failed" | "unknown_outcome";
};

export type HandoffPackage = {
	schemaVersion: 1;
	createdAt: string;
	reason: RoutingReason;
	from: ModelRef;
	to: ModelRef;
	objective: string;
	userInstructions: string[];
	workspace: { root: string; cwd: string };
	implementationState: string;
	completedActions: HandoffAction[];
	changedFiles: string[];
	verificationResults: Array<{
		command: string;
		outcome: "passed" | "failed" | "unknown";
		detail: string;
	}>;
	errors: string[];
	pendingDecisions: string[];
	artifacts: string[];
	authority: { autoApproveTools: boolean; mode: "act" | "plan" };
	/** Always false: the prior model's reasoning is never transferred. */
	reasoningIncluded: false;
	droppedImages: number;
	notices: string[];
};

export const HANDOFF_LIMITS = {
	instructions: 8,
	instructionChars: 1500,
	objectiveChars: 2000,
	stateChars: 2000,
	actions: 40,
	actionSummaryChars: 160,
	files: 50,
	verifications: 10,
	errors: 5,
	errorChars: 300,
	totalPromptChars: 12_000,
} as const;

type ParsedTool = {
	toolName: string;
	input: unknown;
	result: unknown;
	isError: boolean;
	finished: boolean;
};

function parseTool(message: HandoffMessage): ParsedTool | null {
	if (message.role !== "tool") return null;
	let payload: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(message.content);
		if (parsed && typeof parsed === "object") {
			payload = parsed as Record<string, unknown>;
		}
	} catch {
		// Non-JSON tool text: treated as unfinished unless the hook says otherwise.
	}
	const toolName =
		(typeof payload.toolName === "string" && payload.toolName) ||
		message.meta?.toolName ||
		"tool";
	const hasResult = payload.result !== undefined && payload.result !== null;
	// Streamed command output sits in meta.toolOutput while the command is
	// still running, so it never proves the call ended (wave 14, item 22). Only
	// the end hook or a real result does.
	const finished =
		message.meta?.hookEventName === "tool_call_end" || hasResult;
	return {
		toolName,
		input: payload.input,
		result: hasResult ? payload.result : message.meta?.toolOutput,
		isError: payload.isError === true,
		finished,
	};
}

const FILE_WRITE_TOOL =
	/write|edit|replace|create|apply|patch|delete|remove|rename|move|insert/i;
const FILE_KEYS = [
	"path",
	"file_path",
	"filePath",
	"file",
	"target_file",
	"filename",
];

function filesFromInput(input: unknown): string[] {
	if (!input || typeof input !== "object") return [];
	const record = input as Record<string, unknown>;
	const found: string[] = [];
	for (const key of FILE_KEYS) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) found.push(value.trim());
	}
	for (const key of ["files", "paths", "edits"]) {
		const value = record[key];
		if (Array.isArray(value)) {
			for (const entry of value) {
				if (typeof entry === "string") found.push(entry);
				else found.push(...filesFromInput(entry));
			}
		}
	}
	return found;
}

const VERIFY_COMMAND =
	/\b(test|vitest|jest|pytest|tsc|typecheck|lint|build|check|cargo (?:test|check|build)|go (?:test|vet|build))\b/i;

function commandsFromInput(input: unknown): string[] {
	if (!input || typeof input !== "object") return [];
	const record = input as Record<string, unknown>;
	const out: string[] = [];
	for (const key of ["command", "cmd"]) {
		if (typeof record[key] === "string") out.push(record[key] as string);
	}
	if (Array.isArray(record.commands)) {
		for (const c of record.commands) if (typeof c === "string") out.push(c);
	}
	return out;
}

function stringify(value: unknown): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value) ?? "";
	} catch {
		return "";
	}
}

function summarizeAction(tool: ParsedTool): string {
	const files = filesFromInput(tool.input);
	if (files.length > 0)
		return truncate(
			`${tool.toolName} ${files.slice(0, 3).join(", ")}`,
			HANDOFF_LIMITS.actionSummaryChars,
		);
	const commands = commandsFromInput(tool.input);
	if (commands.length > 0)
		return truncate(
			`${tool.toolName}: ${commands[0]}`,
			HANDOFF_LIMITS.actionSummaryChars,
		);
	return truncate(
		`${tool.toolName} ${stringify(tool.input)}`,
		HANDOFF_LIMITS.actionSummaryChars,
	);
}

function verificationOutcome(
	tool: ParsedTool,
): "passed" | "failed" | "unknown" {
	if (!tool.finished) return "unknown";
	if (tool.isError) return "failed";
	const out = stringify(tool.result);
	if (
		/\b(\d+)\s+(?:tests?\s+)?failed\b|\bFAIL\b|error TS\d+|exit code[: ]+[1-9]/i.test(
			out,
		)
	) {
		return "failed";
	}
	return "passed";
}

export function buildHandoffPackage(input: HandoffInput): HandoffPackage {
	const now = input.now ?? new Date();
	// The app's own notes (an earlier handoff, a retry resend) are sent as
	// user turns but are not the user's words: leave them out, or a second
	// Continue nests the first handoff as the "Latest request" (LIVE_APP_TESTS_7
	// new bug 7).
	const userMessages = input.messages.filter(
		(m) => m.role === "user" && m.content.trim() && !isAppNotePrompt(m.content),
	);
	const objectiveSource = userMessages[userMessages.length - 1]?.content ?? "";
	// The first message usually states the goal; the last one the current ask.
	const first = userMessages[0]?.content ?? objectiveSource;
	const objective = safeText(
		first === objectiveSource
			? first
			: `${first}\n\nLatest request: ${objectiveSource}`,
		HANDOFF_LIMITS.objectiveChars,
	);

	const userInstructions = userMessages
		.slice(-HANDOFF_LIMITS.instructions)
		.map((m) => safeText(m.content, HANDOFF_LIMITS.instructionChars));

	const completedActions: HandoffAction[] = [];
	const changed = new Set<string>();
	const verifications: HandoffPackage["verificationResults"] = [];
	const errors: string[] = [];
	const seenToolCallIds = new Set<string>();

	for (const message of input.messages) {
		if (message.role === "error" && message.content.trim()) {
			errors.push(safeText(message.content, HANDOFF_LIMITS.errorChars));
		}
		const tool = parseTool(message);
		if (!tool) continue;
		// A tool start and its end can both exist for one call id: keep one entry.
		const callId = message.meta?.toolCallId;
		if (callId) {
			if (seenToolCallIds.has(callId)) {
				const idx = completedActions.findIndex((a) => a.id === callId);
				if (idx >= 0 && tool.finished) {
					completedActions[idx] = {
						id: callId,
						tool: tool.toolName,
						summary: summarizeAction(tool),
						status: tool.isError ? "failed" : "completed",
					};
				}
				continue;
			}
			seenToolCallIds.add(callId);
		}
		const status: HandoffAction["status"] = !tool.finished
			? "unknown_outcome"
			: tool.isError
				? "failed"
				: "completed";
		completedActions.push({
			id: callId ?? message.id,
			tool: tool.toolName,
			summary: summarizeAction(tool),
			status,
		});
		if (FILE_WRITE_TOOL.test(tool.toolName) && status !== "failed") {
			for (const file of filesFromInput(tool.input)) changed.add(file);
		}
		for (const command of commandsFromInput(tool.input)) {
			if (VERIFY_COMMAND.test(command)) {
				verifications.push({
					command: safeText(command, 160),
					outcome: verificationOutcome(tool),
					detail: safeText(stringify(tool.result), 200),
				});
			}
		}
	}

	const lastAssistant = [...input.messages]
		.reverse()
		.find((m) => m.role === "assistant" && m.content.trim());
	const droppedImages =
		input.targetAcceptsImages === false
			? input.messages.reduce((n, m) => n + (m.images?.length ?? 0), 0)
			: 0;

	const notices: string[] = ["The previous model's reasoning is not included."];
	if (completedActions.some((a) => a.status === "unknown_outcome")) {
		notices.push(
			"Some tool calls were interrupted and their outcome is unknown. Check the workspace before repeating them.",
		);
	}
	if (droppedImages > 0) {
		notices.push(
			`${droppedImages} image${droppedImages === 1 ? "" : "s"} from earlier in the session are not sent to ${input.to.modelId} because it does not accept images.`,
		);
	}

	return {
		schemaVersion: 1,
		createdAt: now.toISOString(),
		reason: input.reason,
		from: input.from,
		to: input.to,
		objective,
		userInstructions,
		workspace: {
			root: input.workspaceRoot,
			cwd: input.cwd ?? input.workspaceRoot,
		},
		implementationState: lastAssistant
			? safeText(lastAssistant.content, HANDOFF_LIMITS.stateChars)
			: "",
		completedActions: completedActions.slice(-HANDOFF_LIMITS.actions),
		changedFiles: [...changed].slice(-HANDOFF_LIMITS.files),
		verificationResults: verifications.slice(-HANDOFF_LIMITS.verifications),
		errors: errors.slice(-HANDOFF_LIMITS.errors),
		pendingDecisions: (input.pendingDecisions ?? []).map((d) =>
			safeText(d, 300),
		),
		artifacts: [],
		authority: input.authority,
		reasoningIncluded: false,
		droppedImages,
		notices,
	};
}

const REASON_TEXT: Record<RoutingReason, string> = {
	app_default: "the app default",
	infra_failure: "the previous model's provider kept failing",
	poor_progress: "the previous model was not making progress",
	model_declined: "the previous model declined or its response was blocked",
	model_unavailable: "the previous model was unavailable",
	spend_limit: "a spending limit was reached",
	manual: "the user chose to switch models",
	user_selected: "the user picked another model",
	cancelled: "the task was cancelled",
};

/** The continuation prompt sent as the next user turn on the new model. */
export function renderHandoffPrompt(pkg: HandoffPackage): string {
	const lines: string[] = [];
	lines.push(
		`${HANDOFF_PROMPT_PREFIX}${pkg.from.modelId} because ${REASON_TEXT[pkg.reason]}. The conversation above is the real history. This note orients you; it is not a new task.`,
	);
	lines.push("");
	lines.push(`Objective: ${pkg.objective}`);
	lines.push(
		`Workspace: ${pkg.workspace.root}${pkg.workspace.cwd !== pkg.workspace.root ? ` (cwd ${pkg.workspace.cwd})` : ""}`,
	);
	lines.push(
		`Authority: ${pkg.authority.mode} mode, tool auto-approval ${pkg.authority.autoApproveTools ? "on" : "off"}. Do not exceed what the user has approved.`,
	);
	if (pkg.implementationState) {
		lines.push(
			"",
			`Where the previous model stopped: ${pkg.implementationState}`,
		);
	}
	if (pkg.changedFiles.length) {
		lines.push("", `Files it changed: ${pkg.changedFiles.join(", ")}`);
	}
	if (pkg.completedActions.length) {
		lines.push("", "Recent actions:");
		for (const a of pkg.completedActions.slice(-15)) {
			lines.push(`- [${a.status}] ${a.summary}`);
		}
	}
	if (pkg.verificationResults.length) {
		lines.push("", "Verification so far:");
		for (const v of pkg.verificationResults)
			lines.push(`- ${v.outcome}: ${v.command}`);
	}
	if (pkg.errors.length) {
		lines.push("", "Recent errors:");
		for (const e of pkg.errors) lines.push(`- ${e}`);
	}
	if (pkg.pendingDecisions.length) {
		lines.push("", "Waiting on the user:");
		for (const d of pkg.pendingDecisions) lines.push(`- ${d}`);
	}
	if (pkg.notices.length) {
		lines.push("", ...pkg.notices.map((n) => `Note: ${n}`));
	}
	lines.push(
		"",
		"Before you continue, re-read the files you are about to change; do not assume the summary above is current. Do not repeat actions marked completed. Then carry on with the objective.",
	);
	return redactSecrets(
		truncate(lines.join("\n"), HANDOFF_LIMITS.totalPromptChars),
	);
}

/**
 * Prompt for a transient-error resend on the same model: no handoff, no
 * repeat. Bug 10 (LIVE_APP_TESTS_6): the old wording ("re-check the workspace
 * first if you are unsure") read as permission to explore, and an automatic
 * retry ran tools nobody asked for. This one forbids that outright.
 */
export const RETRY_CONTINUATION_PROMPT =
	"The previous request failed with a temporary provider error before it finished. Answer my last message as I asked it, and do nothing else. Do not call any tool, read any file or run any command unless my last message asked for it. Do not repeat actions that already completed.";

/** True for the app's own retry resend (so it is not treated as a new request). */
export function isRetryContinuationPrompt(text: string): boolean {
	return text.trim() === RETRY_CONTINUATION_PROMPT;
}

/** First words of every handoff note (renderHandoffPrompt). */
export const HANDOFF_PROMPT_PREFIX = "You are taking over this session from ";

/** True for a handoff note the app sent to the next model. */
export function isHandoffPrompt(text: string): boolean {
	return text.trimStart().startsWith(HANDOFF_PROMPT_PREFIX);
}

/**
 * The app's own notes that travel as user turns: a handoff to another model
 * or a retry resend. They are shown as system notes, not user bubbles, and
 * never count as the user's request.
 */
export function appNotePromptKind(text: string): "handoff" | "retry" | null {
	if (isRetryContinuationPrompt(text)) return "retry";
	if (isHandoffPrompt(text)) return "handoff";
	return null;
}

export function isAppNotePrompt(text: string): boolean {
	return appNotePromptKind(text) !== null;
}
