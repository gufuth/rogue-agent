/**
 * Error taxonomy for routing decisions.
 *
 * Input is whatever the app can see: usually only the flattened error text the
 * runtime reports (`result.text`), sometimes a status, headers or the runtime's
 * `errorClass`. The classifier keys on HTTP status first, then on specific
 * provider phrases. It never inspects the user's request, so it cannot become
 * a content gate.
 */
import { safeText } from "./redact";

export type ErrorKind =
	| "auth"
	| "insufficient_credit"
	| "rate_limit"
	| "provider_unavailable"
	| "network"
	| "local_server_offline"
	| "local_model_not_loaded"
	| "model_not_found"
	| "malformed_tool_args"
	| "context_overflow"
	| "step_limit"
	| "reasoning_budget"
	/** Provider-side moderation or content filter: not the model's decision. */
	| "provider_filtered"
	/**
	 * OpenRouter's routing removed every endpoint (provider preferences, no
	 * fallback, data policy). The model still exists; it is not unavailable.
	 */
	| "provider_routing"
	| "unknown";

export type ClassifiedError = {
	kind: ErrorKind;
	status?: number;
	/** Milliseconds the provider asked us to wait, when it said so. */
	retryAfterMs?: number;
	/** Transient: the same request may succeed later. */
	transient: boolean;
	/** True when nothing structural identified the kind. */
	uncertain: boolean;
	/** Redacted, bounded, safe to log and show. */
	safeMessage: string;
};

export type ErrorInput = {
	message?: string;
	status?: number;
	/** Response headers, case-insensitive keys. */
	headers?: Record<string, string>;
	/** The runtime's coarse class if it was available. */
	runtimeClass?: "context_window_exceeded" | "auth" | "unknown";
	/** Runtime finish reason, e.g. "content-filter". */
	finishReason?: string;
	/** Active provider id so local loopback failures do not show OpenRouter copy. */
	providerId?: string;
	now?: number;
};

/** Message the agent runtime uses for an empty, content-filtered turn. */
const CONTENT_FILTER_TURN = /blocked by a content filter/i;

const STATUS_FROM_TEXT = [
	/\bstatus(?:\s*code)?["']?\s*[:=]?\s*(\d{3})\b/i,
	/\bHTTP\s+(\d{3})\b/i,
	/["']code["']\s*:\s*(\d{3})\b/i,
	/\b(?:error|Error)\s+(\d{3})\b/,
	/^(\d{3})\b/,
];

export function extractStatus(message: string): number | undefined {
	for (const pattern of STATUS_FROM_TEXT) {
		const hit = pattern.exec(message);
		if (hit?.[1]) {
			const status = Number(hit[1]);
			if (status >= 400 && status <= 599) return status;
		}
	}
	return undefined;
}

function headerValue(
	headers: Record<string, string> | undefined,
	name: string,
): string | undefined {
	if (!headers) return undefined;
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lower) return value;
	}
	return undefined;
}

/** Retry-After: delta-seconds or HTTP-date; also "retry after N seconds" in text. */
export function parseRetryAfterMs(
	input: Pick<ErrorInput, "headers" | "message" | "now">,
): number | undefined {
	const now = input.now ?? Date.now();
	const header = headerValue(input.headers, "retry-after")?.trim();
	if (header) {
		if (/^\d+(?:\.\d+)?$/.test(header)) {
			return Math.round(Number(header) * 1000);
		}
		const date = Date.parse(header);
		if (!Number.isNaN(date)) return Math.max(0, date - now);
	}
	const text = input.message ?? "";
	const hit =
		/retry[\s_-]*after(?:[\s_-]*seconds)?["']?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds|s|sec|seconds)?/i.exec(
			text,
		) ?? /try again in\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?/i.exec(text);
	if (hit?.[1]) {
		const value = Number(hit[1]);
		const unit = (hit[2] ?? "s").toLowerCase();
		return Math.round(unit.startsWith("m") ? value : value * 1000);
	}
	return undefined;
}

const CONTEXT_PATTERNS = [
	/\bcontext\s*(?:length|window|limit)\b/i,
	/\bmaximum\s*context\b/i,
	/\btoo\s*many\s*tokens?\b/i,
	/\b(?:input|prompt)\s+is\s+too\s+long\b/i,
	/reduce\s+the\s+length\s+of\s+the\s+messages/i,
];
const CREDIT_PATTERNS = [
	/insufficient\s+(?:credits?|funds|balance)/i,
	/requires?\s+more\s+credits/i,
	/payment\s+required/i,
	/credit\s+(?:limit|balance)/i,
	/can only afford/i,
];
// OpenRouter's routing 404: endpoints exist but the request's provider
// preferences filtered all of them out. Matched only on explicit routing
// markers, because a bare "No endpoints found for X" can mean a delisted model.
const ROUTING_FILTER_PATTERNS = [
	/removed during routing/i,
	/Filter by \w+/,
	/failed_routing_step/i,
	/no endpoints found (?:after filtering|matching your (?:data|privacy) polic)/i,
];
// An upstream provider failed for a model it lists (Google Vertex "Publisher
// model ... was not found", delivered inside an HTTP 200 stream). A provider
// failure, not the model being gone from OpenRouter.
const UPSTREAM_PROVIDER_PATTERNS = [
	/publisher model/i,
	/project does not have access/i,
	/upstream (?:provider )?error/i,
];
const NOT_FOUND_PATTERNS = [
	/no\s+endpoints?\s+found/i,
	/model\s+(?:not\s+found|is\s+not\s+available|does\s+not\s+exist)/i,
	/no\s+allowed\s+providers/i,
];
const MALFORMED_TOOL_PATTERNS = [
	/rejected before execution/i,
	/invalid\s+input\s+for\s+tool/i,
	/AI_JSONParseError/i,
	/AI_InvalidToolInputError/i,
];
const MODERATION_PATTERNS = [
	/moderation/i,
	/\bflagged\b/i,
	/content\s+(?:filter|policy)/i,
];
const UNAVAILABLE_PATTERNS = [
	/provider returned error/i,
	/service\s+unavailable/i,
	/overloaded/i,
	/bad gateway/i,
	/gateway time-?out/i,
	/temporarily/i,
	// Build 25: a 500 whose body says only "Internal Server Error" carries no
	// status the parser can read, so it fell through to "unknown" and the
	// banner showed the raw server text.
	/internal\s+server\s+error/i,
];
const NETWORK_PATTERNS = [
	/ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE/,
	/ConnectionRefused|Unable to connect|Is the computer able to access the url/i,
	/fetch failed/i,
	/network\s+(?:error|request\s+failed)/i,
	/socket hang up/i,
	/stream\s+(?:ended|closed)\s+(?:unexpectedly|without)/i,
	/timed?\s*out/i,
];

const any = (patterns: RegExp[], text: string) =>
	patterns.some((pattern) => pattern.test(text));

export function classifyRoutingError(input: ErrorInput): ClassifiedError {
	const message = input.message ?? "";
	const status = input.status ?? extractStatus(message);
	const retryAfterMs = parseRetryAfterMs({ ...input, message });
	const safeMessage = safeText(message || "Unknown error");
	const done = (
		kind: ErrorKind,
		transient: boolean,
		uncertain = false,
	): ClassifiedError => ({
		kind,
		transient,
		uncertain,
		safeMessage,
		...(status !== undefined ? { status } : {}),
		...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
	});

	if (
		input.finishReason === "content-filter" ||
		CONTENT_FILTER_TURN.test(message)
	) {
		return done("provider_filtered", false);
	}
	// A 403 is NOT automatically an auth failure: OpenRouter returns 403 for
	// moderated input. Moderation wording is checked before the auth status.
	if (status === 403 && any(MODERATION_PATTERNS, message)) {
		return done("provider_filtered", false);
	}
	if (/exceeded maxIterations\s*\(\d+\)|step safety limit/i.test(message)) {
		return done("step_limit", false);
	}
	if (/local reasoning budget|stuck in a thinking loop|repeated itself while thinking|entire reply limit on hidden thinking|used its entire reply limit|reasoning_budget_exceeded|reasoning_repetition/i.test(message)) {
		return done("reasoning_budget", false);
	}
	if (status === 402 || any(CREDIT_PATTERNS, message)) {
		return done("insufficient_credit", false);
	}
	if (
		status === 401 ||
		status === 403 ||
		input.runtimeClass === "auth" ||
		// "User not found." is OpenRouter's 401 body for a key it does not know
		// (measured live in Build 24: the run said only "User not found." and
		// offered other models, which would fail with the same key).
		// Build 25: formatRunError rewrites that body to "the provider did not
		// accept the API key" BEFORE the routing engine reads it (measured live:
		// the banner said "could not identify"), so the plain wording counts too.
		/no\s+auth(?:entication)?\s+credentials|invalid\s+(?:api\s*)?key|incorrect\s+api\s*key|unauthorized|\buser\s+not\s+found\b|did\s+not\s+accept\s+the\s+api\s+key/i.test(
			message,
		)
	) {
		return done("auth", false);
	}
	if (status === 429 || /rate[\s_-]?limit|too many requests/i.test(message)) {
		return done("rate_limit", true);
	}
	if (any(MALFORMED_TOOL_PATTERNS, message)) {
		return done("malformed_tool_args", false);
	}
	if (
		input.runtimeClass === "context_window_exceeded" ||
		((status === undefined ||
			status === 400 ||
			status === 413 ||
			status === 422) &&
			any(CONTEXT_PATTERNS, message))
	) {
		return done("context_overflow", false);
	}
	if (any(ROUTING_FILTER_PATTERNS, message)) {
		return done("provider_routing", false);
	}
	if (any(UPSTREAM_PROVIDER_PATTERNS, message)) {
		return done("provider_unavailable", true);
	}
	if (status === 404 || any(NOT_FOUND_PATTERNS, message)) {
		return done("model_not_found", false);
	}
	if (
		status !== undefined &&
		(status >= 500 || status === 408 || status === 409 || status === 425)
	) {
		return done("provider_unavailable", true);
	}
	if (any(NETWORK_PATTERNS, message)) {
		const isLocal =
			input.providerId === "lmstudio" ||
			input.providerId === "strata" ||
			input.providerId === "ollama";
		if (isLocal) {
			return done("local_server_offline", false);
		}
		return done("network", true);
	}
	if (any(UNAVAILABLE_PATTERNS, message)) {
		return done("provider_unavailable", true);
	}
	if (status !== undefined && status >= 400 && status < 500) {
		return done("unknown", false);
	}
	return done("unknown", false, true);
}

export function describeErrorKind(kind: ErrorKind, providerId?: string): string {
	switch (kind) {
		case "local_server_offline":
			if (providerId === "strata") {
				return "Strata is offline at http://127.0.0.1:8080/v1. Click Try again to start it, or switch to OpenRouter.";
			}
			if (providerId === "lmstudio") {
				return "LM Studio is offline at http://127.0.0.1:1234/v1. Click Try again to start it, or switch to OpenRouter.";
			}
			return "The local model server is offline. Start the local server or switch to OpenRouter.";
		case "local_model_not_loaded":
			return "No model is loaded in the local server. Load a model or switch to OpenRouter.";
		case "auth":
			return "OpenRouter rejected the API key.";
		case "insufficient_credit":
			return "The OpenRouter account is out of credit.";
		case "rate_limit":
			return "OpenRouter or the provider is rate limiting requests.";
		case "provider_unavailable":
			return "The model provider is temporarily unavailable.";
		case "network":
			return "The connection to OpenRouter failed.";
		case "model_not_found":
			return "This model has no available provider right now.";
		case "provider_routing":
			return "OpenRouter found no provider for this model that fits your provider settings (preferred providers, failover, data policy). The model itself is still available.";
		case "malformed_tool_args":
			return "The model sent a tool call that was not valid.";
		case "context_overflow":
			return "The conversation is too large for this model.";
		case "step_limit":
			return 'Hit the step safety limit for this run. Send "continue" to pick up where it stopped, or switch to a cloud model.';
		case "reasoning_budget":
			return "The local model got stuck thinking without answering. Try again, or switch to a faster model.";
		case "provider_filtered":
			return "The provider's safety filter blocked this response. This is a provider decision, not the model's.";
		default:
			return "The request failed for a reason the app could not identify.";
	}
}
