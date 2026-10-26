/**
 * Rogue Agent: detect a tool call the model wrote out as visible text instead
 * of issuing it as a real tool call.
 *
 * Open models served through OpenRouter (DeepSeek V4 Pro, Kimi, Qwen) sometimes
 * print their native tool-call markup into the answer text (Cline issue
 * #10551). The run then "completes" with nothing done. This module only
 * DETECTS; the agent loop decides what to do (one corrective nudge per run).
 *
 * Two tiers, chosen so ordinary prose and code samples never match:
 * - Strong: special markup that only shows up when a model leaks its own
 *   tool-call format (`<tool_call>`, `<function_call(s)>`, `<invoke name=..>`,
 *   DeepSeek DSML / tool tokens, Kimi section tokens, Qwen `<function=..>`,
 *   Cline-style `<known_tool><param>..</param></known_tool>`). Counted only
 *   outside fenced code blocks.
 * - Weak: a JSON object shaped like a call (`{"name": known, "arguments": {}}`)
 *   or a fence whose info string is a known tool name. Counted only when it is
 *   the very end of the message, the prose before it is short, and that prose
 *   does not introduce an example ("for example", "looks like", "format").
 *
 * Every match must name a tool that is registered for this run.
 */

export type PlainTextToolCallFormat =
	| "tool_call_tag"
	| "function_call_tag"
	| "invoke_tag"
	| "function_equals_tag"
	| "deepseek_tokens"
	| "kimi_tokens"
	| "cline_xml"
	| "json_object"
	| "named_fence";

export interface PlainTextToolCallMatch {
	toolName: string;
	format: PlainTextToolCallFormat;
}

/** Longest prose allowed in front of a weak (JSON / fence) match. */
export const PLAIN_TEXT_TOOL_CALL_MAX_LEAD_CHARS = 160;

const EXAMPLE_LEAD_PATTERN =
	/\b(example|e\.g\.|for instance|looks like|look like|like this|format|schema|sample|syntax|shape|template)\b/i;

/**
 * A prompt that asks ABOUT calls (show me one, as JSON, its format) makes a
 * call-shaped JSON answer the requested content, not a leak.
 */
const PROMPT_ASKS_ABOUT_CALLS_PATTERN =
	/\b(json|example|format|schema|syntax|sample|template|tool[ _-]?calls?|function[ _-]?calls?|show me)\b|look like/i;

export interface PlainTextToolCallOptions {
	/**
	 * The latest prompt the person typed. When it names the matched tool or
	 * asks about calls, the weak (JSON / fence) tier stays silent.
	 */
	userPrompt?: string;
}

function promptAsksAboutCall(
	prompt: string | undefined,
	toolName: string,
): boolean {
	if (!prompt?.trim()) return false;
	if (PROMPT_ASKS_ABOUT_CALLS_PATTERN.test(prompt)) return true;
	return new RegExp(`(^|\\W)${escapeRegExp(toolName)}($|\\W)`, "i").test(
		prompt,
	);
}

const ARG_KEYS = ["arguments", "input", "parameters", "args", "params"];

const FENCE_PATTERN =
	/(^|\n)[ \t]*(```|~~~)[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;
const FENCE_CAPTURE_PATTERN =
	/(^|\n)[ \t]*(```|~~~)[ \t]*([^\n]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g;
const INLINE_CODE_PATTERN = /`[^`\n]+`/g;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Model-specific decorations around a tool name: Kimi's `functions.read_file:0`,
 * a `functions.` / `default_api.` namespace, quotes.
 */
export function normalizePlainTextToolName(raw: string): string {
	let name = raw.trim().replace(/^["'`]+|["'`]+$/g, "");
	name = name.replace(/^(?:functions|default_api|tools)\./, "");
	name = name.replace(/:\d+$/, "");
	return name.trim();
}

function resolveKnownName(
	raw: string | undefined,
	known: ReadonlyMap<string, string>,
): string | undefined {
	if (!raw) return undefined;
	const normalized = normalizePlainTextToolName(raw);
	if (!normalized) return undefined;
	return known.get(normalized) ?? known.get(normalized.toLowerCase());
}

function buildKnownMap(names: Iterable<string>): Map<string, string> {
	const map = new Map<string, string>();
	for (const name of names) {
		const trimmed = name.trim();
		if (!trimmed) continue;
		map.set(trimmed, trimmed);
		if (!map.has(trimmed.toLowerCase()))
			map.set(trimmed.toLowerCase(), trimmed);
	}
	return map;
}

function stripFences(text: string): string {
	return text.replace(FENCE_PATTERN, "$1").replace(INLINE_CODE_PATTERN, " ");
}

/** Name of the first JSON-ish `"name": "x"` (or tool/function) key in `body`. */
function nameFromJsonish(body: string): string | undefined {
	const match = body.match(
		/"(?:name|tool|tool_name|function)"\s*:\s*"([^"\\]{1,120})"/,
	);
	return match?.[1];
}

function detectStrong(
	outside: string,
	known: ReadonlyMap<string, string>,
): PlainTextToolCallMatch | undefined {
	// <tool_call> {json} </tool_call>  (Qwen, Hermes, many open models)
	for (const match of outside.matchAll(
		/<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g,
	)) {
		const body = match[1] ?? "";
		const name =
			resolveKnownName(nameFromJsonish(body), known) ??
			resolveKnownName(body.match(/<function=([^>\s]+)>/)?.[1], known) ??
			resolveKnownName(
				body.match(/<invoke\s+name\s*=\s*["']([^"']+)["']/)?.[1],
				known,
			);
		if (name) return { toolName: name, format: "tool_call_tag" };
	}
	// <function_call> {json} </function_call>
	for (const match of outside.matchAll(
		/<function_call>([\s\S]*?)(?:<\/function_call>|$)/g,
	)) {
		const name = resolveKnownName(nameFromJsonish(match[1] ?? ""), known);
		if (name) return { toolName: name, format: "function_call_tag" };
	}
	// <invoke name="x">, also inside <function_calls> and DeepSeek DSML
	// (`<｜DSML｜invoke name="x">`).
	for (const match of outside.matchAll(
		/<(?:[｜|]\s*DSML\s*[｜|]\s*)?invoke\s+name\s*=\s*["']([^"']+)["']/g,
	)) {
		const name = resolveKnownName(match[1], known);
		if (name) return { toolName: name, format: "invoke_tag" };
	}
	// Qwen3-Coder: <function=read_file> <parameter=path>..</parameter> </function>
	for (const match of outside.matchAll(/<function=([^>\s]+)>/g)) {
		const name = resolveKnownName(match[1], known);
		if (name) return { toolName: name, format: "function_equals_tag" };
	}
	// DeepSeek V3/V3.1 tokens:
	// <｜tool▁call▁begin｜>function<｜tool▁sep｜>read_file
	// <｜tool▁call▁begin｜>read_file<｜tool▁sep｜>{...}
	for (const match of outside.matchAll(
		/<｜tool[▁_]call[▁_]begin｜>\s*(?:function\s*<｜tool[▁_]sep｜>\s*)?([\w.:-]+)/g,
	)) {
		const name = resolveKnownName(match[1], known);
		if (name) return { toolName: name, format: "deepseek_tokens" };
	}
	// Kimi K2: <|tool_call_begin|> functions.read_file:0 <|tool_call_argument_begin|>
	for (const match of outside.matchAll(/<\|tool_call_begin\|>\s*([\w.:-]+)/g)) {
		const name = resolveKnownName(match[1], known);
		if (name) return { toolName: name, format: "kimi_tokens" };
	}
	// Cline's older XML tool format: <read_file><path>a.ts</path></read_file>
	for (const name of new Set(known.values())) {
		const escaped = escapeRegExp(name);
		const pattern = new RegExp(
			`<${escaped}>\\s*<([A-Za-z_][\\w-]*)>[\\s\\S]*?</\\1>[\\s\\S]*?</${escaped}>`,
		);
		if (pattern.test(outside)) return { toolName: name, format: "cline_xml" };
	}
	return undefined;
}

function callNameFromParsed(
	value: unknown,
	known: ReadonlyMap<string, string>,
): string | undefined {
	const candidates = Array.isArray(value) ? value : [value];
	if (candidates.length === 0) return undefined;
	let first: string | undefined;
	for (const candidate of candidates) {
		if (!candidate || typeof candidate !== "object") return undefined;
		const record = candidate as Record<string, unknown>;
		const fn =
			record.function && typeof record.function === "object"
				? (record.function as Record<string, unknown>)
				: undefined;
		const rawName =
			(typeof record.name === "string" && record.name) ||
			(typeof record.tool === "string" && record.tool) ||
			(typeof record.tool_name === "string" && record.tool_name) ||
			(typeof record.function === "string" && record.function) ||
			(fn && typeof fn.name === "string" ? fn.name : undefined);
		const name = resolveKnownName(rawName || undefined, known);
		if (!name) return undefined;
		const argSource = fn ?? record;
		const hasArgs = ARG_KEYS.some((key) => {
			const arg = argSource[key] ?? record[key];
			return (
				(arg !== null && typeof arg === "object") || typeof arg === "string"
			);
		});
		if (!hasArgs) return undefined;
		first ??= name;
	}
	return first;
}

function leadIsShortPlainIntro(lead: string): boolean {
	const trimmed = lead.trim();
	if (trimmed.length > PLAIN_TEXT_TOOL_CALL_MAX_LEAD_CHARS) return false;
	return !EXAMPLE_LEAD_PATTERN.test(trimmed);
}

function detectWeak(
	text: string,
	known: ReadonlyMap<string, string>,
): PlainTextToolCallMatch | undefined {
	const trimmed = text.replace(/\s+$/, "");
	// A trailing fence: ```lang\nbody\n``` that closes the message.
	const fences = [...trimmed.matchAll(FENCE_CAPTURE_PATTERN)];
	const fence = fences.at(-1);
	if (fence && (fence.index ?? 0) + fence[0].length === trimmed.length) {
		const lead = trimmed.slice(0, fence.index ?? 0);
		if (fences.length > 1 || !leadIsShortPlainIntro(lead)) return undefined;
		const info = (fence[3] ?? "").trim();
		const body = (fence[4] ?? "").trim();
		const infoName = resolveKnownName(info.split(/\s+/)[0], known);
		if (infoName && body.length > 0) {
			return { toolName: infoName, format: "named_fence" };
		}
		try {
			const name = callNameFromParsed(JSON.parse(body), known);
			if (name) return { toolName: name, format: "json_object" };
		} catch {
			// Not JSON: a real code sample.
		}
		return undefined;
	}
	// A trailing bare JSON object or array that starts on its own line.
	if (!/[}\]]$/.test(trimmed)) return undefined;
	const starts: number[] = [];
	for (let index = 0; index < trimmed.length; index += 1) {
		const char = trimmed[index];
		if (
			(char === "{" || char === "[") &&
			(index === 0 || trimmed[index - 1] === "\n")
		) {
			starts.push(index);
		}
	}
	for (const start of starts.slice(0, 50)) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed.slice(start));
		} catch {
			continue;
		}
		if (!leadIsShortPlainIntro(trimmed.slice(0, start))) return undefined;
		const name = callNameFromParsed(parsed, known);
		return name ? { toolName: name, format: "json_object" } : undefined;
	}
	return undefined;
}

/**
 * The tool call written as text in `text`, if any, naming one of
 * `knownToolNames`. Pure; never throws.
 */
export function detectPlainTextToolCall(
	text: string,
	knownToolNames: Iterable<string>,
	options: PlainTextToolCallOptions = {},
): PlainTextToolCallMatch | undefined {
	if (!text || !text.trim()) return undefined;
	const known = buildKnownMap(knownToolNames);
	if (known.size === 0) return undefined;
	const strong = detectStrong(stripFences(text), known);
	if (strong) return strong;
	const weak = detectWeak(text, known);
	if (weak && promptAsksAboutCall(options.userPrompt, weak.toolName)) {
		return undefined;
	}
	return weak;
}

/**
 * Message-level check: only an assistant turn with visible text and no real
 * tool call can carry a text tool call. Reasoning is ignored.
 */
export function findPlainTextToolCallInParts(
	parts: ReadonlyArray<{ type: string; text?: unknown }>,
	knownToolNames: Iterable<string>,
	options: PlainTextToolCallOptions = {},
): PlainTextToolCallMatch | undefined {
	if (parts.some((part) => part.type === "tool-call")) return undefined;
	const text = parts
		.filter(
			(part): part is { type: "text"; text: string } =>
				part.type === "text" && typeof part.text === "string",
		)
		.map((part) => part.text)
		.join("");
	return detectPlainTextToolCall(text, knownToolNames, options);
}
