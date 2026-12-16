import {
	buildToolSummary,
	type ToolSummary,
} from "@cline/ui/components/agent-chat/tool-summary";
import type { ChatMessage } from "@/lib/chat-schema";
import { toolOutputFailure } from "@/lib/tool-failure";

/**
 * Thin presentation layer between the desktop chat transcript and the shared
 * `@cline/ui` tool-summary module: it owns the app's tool-message payload
 * schema and hook-event conventions, then delegates label/detail/diff
 * construction to `buildToolSummary`.
 */
export type ToolPayload = {
	toolName?: string;
	input?: unknown;
	result?: unknown;
	isError?: boolean;
};

export function parseJsonString(value: string): unknown {
	try {
		return JSON.parse(value) as unknown;
	} catch {
		return value;
	}
}

export function normalizeDisplayValue(value: unknown): unknown {
	if (typeof value !== "string") {
		return value;
	}
	const trimmed = value.trim();
	if (
		(trimmed.startsWith("{") && trimmed.endsWith("}")) ||
		(trimmed.startsWith("[") && trimmed.endsWith("]"))
	) {
		return parseJsonString(trimmed);
	}
	return value;
}

export function formatToolValue(value: unknown): string {
	const normalized = normalizeDisplayValue(value);
	if (normalized == null) {
		return "";
	}
	if (typeof normalized === "string") {
		return normalized;
	}
	if (
		typeof normalized === "object" &&
		"error" in normalized &&
		typeof normalized.error === "string"
	) {
		return normalized.error;
	}
	try {
		return JSON.stringify(normalized, null, 2);
	} catch {
		return String(normalized);
	}
}

function asRecord(value: unknown): Record<string, unknown> | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	return value as Record<string, unknown>;
}

function recordString(
	record: Record<string, unknown> | null | undefined,
	key: string,
	fallback = "",
): string {
	const value = record?.[key];
	return typeof value === "string" && value.length > 0 ? value : fallback;
}

export function extractRunCommandOutput(value: unknown): string {
	const normalized = normalizeDisplayValue(value);
	if (typeof normalized === "string") return normalized;
	const records = Array.isArray(normalized)
		? normalized.map(asRecord).filter((record) => record !== null)
		: [asRecord(normalized)].filter((record) => record !== null);
	const includeCommand = records.length > 1;
	return records
		.map((record) => {
			const result = recordString(record, "result");
			const error = recordString(record, "error");
			const output = result || error;
			if (!output) return "";
			const query = recordString(record, "query");
			return includeCommand && query ? `$ ${query}\n${output}` : output;
		})
		.filter(Boolean)
		.join("\n\n");
}

/**
 * The final answer carried in a `submit_and_exit` call's input. Present as
 * soon as the call starts; the result merely echoes it back.
 */
export function extractSubmitSummaryText(payload: ToolPayload | null): string {
	const input = asRecord(normalizeDisplayValue(payload?.input));
	return recordString(input, "summary");
}

export function parseToolPayload(raw: string): ToolPayload | null {
	let payload: ToolPayload;
	try {
		payload = JSON.parse(raw) as ToolPayload;
	} catch {
		return null;
	}
	// Payloads stored before failures were detected keep `isError: false` next
	// to a result that says `success: false`; read those as failures too.
	if (
		payload &&
		typeof payload === "object" &&
		!payload.isError &&
		toolOutputFailure(payload.result)
	) {
		return { ...payload, isError: true };
	}
	return payload;
}

const IN_PROGRESS_VERB =
	/^(Running|Reading|Editing|Searching|Fetching|Spawning|Using|Asking|Calling|Applying|Completing|Writing|Listing|Generating|Checking)\b\s*/;

/**
 * Label for a call that has no result and whose run is no longer active: the
 * app stopped or crashed while it ran, so its outcome is unknown. Never says
 * "Running" (it is not) or a past-tense verb (it may not have finished).
 */
export function interruptedLabelParts(
	parts: readonly { text: string; code?: boolean }[],
): { text: string; code?: boolean }[] {
	const [first, ...rest] = parts;
	if (!first) return [{ text: "Interrupted" }];
	const remainder = first.code ? first.text : first.text.replace(IN_PROGRESS_VERB, "");
	return [
		{ text: "Interrupted: " },
		...(remainder ? [{ ...first, text: remainder }] : []),
		...rest,
	];
}

export type ToolPresentation = {
	message: ChatMessage;
	payload: ToolPayload | null;
	toolName: string;
	inProgress: boolean;
	summary: ToolSummary;
};

export function humanizeMcpToolName(toolName: string): string {
	if (!toolName.startsWith("mcp__") && !toolName.includes("__")) return toolName;
	const parts = toolName.replace(/^mcp__/, "").split("__").filter(Boolean);
	return parts.map((p) => p.replace(/[_-]+/g, " ")).join(": ") || toolName;
}

export function buildToolPresentation(message: ChatMessage): ToolPresentation {
	const payload = parseToolPayload(message.content);
	const rawToolName = message.meta?.toolName || payload?.toolName || "tool";
	const toolName = humanizeMcpToolName(rawToolName);
	const hookEventName = message.meta?.hookEventName;
	const inProgress =
		hookEventName === "tool_call_start" ||
		hookEventName === "history_tool_use" ||
		(Boolean(payload) && payload?.result == null && !payload?.isError);
	const summary = buildToolSummary({
		toolName,
		input: payload?.input,
		result: payload?.result,
		isError: Boolean(payload?.isError),
		inProgress,
	});
	return { message, payload, toolName: rawToolName, inProgress, summary };
}

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

const countLines = (text: string): number =>
	text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;

/** "(+12 -3)", or "(+12)" when nothing was removed. */
const plusMinus = (added: number, removed: number): string =>
	removed > 0 ? `(+${added} -${removed})` : `(+${added})`;

/**
 * One plain line for a file create or edit row, so the chat never prints the
 * whole file by default: "Created index.html (+36)", "Edited app.js (+12 -3)",
 * "Changed 3 files (+20 -4)". Returns null for anything that is not a file change
 * (reads, commands). `path` is the full path for a tooltip.
 */
export function fileChangeLine(
	summary: Pick<ToolSummary, "items">,
): { text: string; path: string } | null {
	const files = summary.items.filter(
		(item): item is Extract<ToolSummary["items"][number], { type: "file" }> =>
			item.type === "file" &&
			(item.additions !== undefined ||
				item.deletions !== undefined ||
				item.newText !== undefined ||
				item.hunks !== undefined),
	);
	if (files.length === 0) return null;
	if (files.length > 1) {
		const add = files.reduce((n, f) => n + (f.additions ?? 0), 0);
		const del = files.reduce((n, f) => n + (f.deletions ?? 0), 0);
		return {
			text: `Changed ${files.length} files ${plusMinus(add, del)}`,
			path: files.map((f) => f.displayPath).join("\n"),
		};
	}
	const file = files[0];
	const name = baseName(file.displayPath || file.path);
	const created =
		file.oldText === undefined && file.newText !== undefined && !file.hunks;
	if (created) {
		const lines = countLines(file.newText ?? "");
		return {
			text: `Created ${name} ${plusMinus(lines, 0)}`,
			path: file.displayPath || file.path,
		};
	}
	return {
		text: `Edited ${name} ${plusMinus(file.additions ?? 0, file.deletions ?? 0)}`,
		path: file.displayPath || file.path,
	};
}

/**
 * A read row named by what it read, not by a count: "Read: budget.xlsx,
 * notes.md" instead of "Read 2 files". Null when the call names no files.
 */
export function readNamesLabel(summary: Pick<ToolSummary, "kind" | "items">): string | null {
	if (summary.kind !== "read") return null;
	const names: string[] = [];
	for (const item of summary.items) {
		if (item.type !== "file") continue;
		const name = baseName(item.displayPath || item.path);
		if (name && !names.includes(name)) names.push(name);
	}
	if (names.length === 0) return null;
	const shown = names.slice(0, 3).join(", ");
	return names.length > 3 ? `Read: ${shown} and ${names.length - 3} more` : `Read: ${shown}`;
}
