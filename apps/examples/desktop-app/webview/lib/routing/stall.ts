/**
 * Poor-progress detection (directive case B). Pure and deliberately
 * conservative: it only reports a stall for the same tool failing the same way
 * repeatedly, or malformed tool arguments repeating. It never judges whether a
 * response is "good".
 */
import { toolOutputFailure } from "../tool-failure";
import { redactSecrets } from "./redact";

export type StallMessage = {
	role: string;
	content: string;
	meta?: { toolName?: string; toolOutput?: string; userRunSpan?: number };
};

export type StallVerdict =
	| { stalled: false }
	| { stalled: true; detail: string };

export const STALL_REPEAT_THRESHOLD = 3;

const FAILURE_WORDS =
	/\b(error|failed|failure|invalid|enoent|eacces|not found|no such file|cannot|can't|denied|exception|traceback)\b/i;
const MALFORMED_WORDS =
	/(invalid|malformed|unparseable|could not parse|failed to parse)[^.\n]{0,40}(tool|argument|json|input)/i;

function fingerprint(text: string): string {
	return redactSecrets(text)
		.toLowerCase()
		.replace(/\d+/g, "#")
		.replace(/\s+/g, " ")
		.slice(0, 160);
}

type Outcome = { tool: string; failed: boolean; text: string };

/**
 * One finished tool result as a failed/ok outcome. A saved tool message
 * carries a structured payload ({ toolName, result, isError }); that is the
 * only thing trusted when present, so a successful read whose text happens to
 * say "error" never counts. Only a message with no structured payload at all
 * falls back to scanning its output text for failure words.
 */
function outcomeOf(m: StallMessage): Outcome | null {
	const tool = m.meta?.toolName;
	if (m.role !== "tool" || !tool) return null;
	let payload: { isError?: unknown; result?: unknown } | null = null;
	try {
		const parsed: unknown = JSON.parse(m.content);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rec = parsed as { toolName?: unknown; isError?: unknown; result?: unknown };
			if ("isError" in rec || "result" in rec || "toolName" in rec) payload = rec;
		}
	} catch {
		payload = null;
	}
	if (payload) {
		if (payload.result == null && !payload.isError) return null; // still running
		const failure = toolOutputFailure(payload.result);
		const failed = payload.isError === true || failure !== undefined;
		const text =
			failure ??
			(typeof payload.result === "string"
				? payload.result
				: JSON.stringify(payload.result ?? ""));
		return { tool, failed, text };
	}
	const text = m.meta?.toolOutput ?? m.content ?? "";
	return { tool, failed: FAILURE_WORDS.test(text), text };
}

/** Messages of the current request: everything after the last real user turn. */
function currentRequest(messages: readonly StallMessage[]): readonly StallMessage[] {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as StallMessage;
		if (m.role === "user" && m.meta?.userRunSpan !== 0) return messages.slice(i + 1);
	}
	return messages;
}

export function detectStall(
	messages: readonly StallMessage[],
	threshold = STALL_REPEAT_THRESHOLD,
): StallVerdict {
	const outcomes: Outcome[] = [];
	for (const m of currentRequest(messages)) {
		const o = outcomeOf(m);
		if (o) outcomes.push(o);
	}
	// Only the trailing streak counts: a failure run that later broke is history.
	let run = 0;
	let runTool = "";
	let runPrint = "";
	for (let i = outcomes.length - 1; i >= 0; i--) {
		const o = outcomes[i] as Outcome;
		if (!o.failed) break;
		const print = fingerprint(o.text);
		if (run === 0) {
			runTool = o.tool;
			runPrint = print;
			run = 1;
		} else if (o.tool === runTool && print === runPrint) run += 1;
		else break;
	}
	if (run >= threshold) {
		return {
			stalled: true,
			detail: `The same ${runTool} call failed the same way ${run} times in a row.`,
		};
	}
	// Malformed arguments may differ in wording; count them over the trailing failures.
	let trailingMalformed = 0;
	for (let i = outcomes.length - 1; i >= 0; i--) {
		const o = outcomes[i] as Outcome;
		if (!o.failed) break;
		if (MALFORMED_WORDS.test(o.text)) trailingMalformed += 1;
	}
	if (trailingMalformed >= threshold) {
		return {
			stalled: true,
			detail: `The model sent malformed tool arguments ${trailingMalformed} times.`,
		};
	}
	return { stalled: false };
}
