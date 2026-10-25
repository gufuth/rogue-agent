/**
 * Poor-progress detection (directive case B). Pure and deliberately
 * conservative: it only reports a stall for the same tool failing the same way
 * repeatedly, or malformed tool arguments repeating. It never judges whether a
 * response is "good".
 */
import { redactSecrets } from "./redact";

export type StallMessage = {
	role: string;
	content: string;
	meta?: { toolName?: string; toolOutput?: string };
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

export function detectStall(
	messages: readonly StallMessage[],
	threshold = STALL_REPEAT_THRESHOLD,
): StallVerdict {
	const results = messages.filter((m) => m.role === "tool" && m.meta?.toolName);
	let runTool = "";
	let runPrint = "";
	let run = 0;
	let malformed = 0;
	for (const m of results) {
		const text = m.meta?.toolOutput ?? m.content ?? "";
		if (!FAILURE_WORDS.test(text)) {
			run = 0;
			runTool = "";
			runPrint = "";
			malformed = 0;
			continue;
		}
		if (MALFORMED_WORDS.test(text)) malformed += 1;
		const print = fingerprint(text);
		if (m.meta?.toolName === runTool && print === runPrint) run += 1;
		else {
			runTool = m.meta?.toolName ?? "";
			runPrint = print;
			run = 1;
		}
		if (run >= threshold) {
			return {
				stalled: true,
				detail: `The same ${runTool} call failed the same way ${run} times in a row.`,
			};
		}
		if (malformed >= threshold) {
			return {
				stalled: true,
				detail: `The model sent malformed tool arguments ${malformed} times.`,
			};
		}
	}
	return { stalled: false };
}
