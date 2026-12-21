import type { ProviderAuthInfo } from "@cline/shared/browser";
import {
	isCredentialFailure,
	resolveCredentialFailureHint,
} from "@/hooks/chat-session/helpers";

/** Error-role notice that is not a failure and is shown verbatim. */
export const HUB_INTERRUPTED_MESSAGE_KIND = "hub_interrupted";

/** The same presentation for live failures and restored transcript errors. */
export function formatRunError(
	detail: string,
	providerId = "",
	providerAuth?: ProviderAuthInfo,
): string {
	// Build 25: OpenRouter's whole 401 body for a key it does not know is
	// "User not found.", which reads as an account problem. Say what it means.
	const unknownKey = /^(the run failed:?\s*)?user not found\.?$/i.test(
		detail.trim(),
	);
	const description = unknownKey
		? "the provider did not accept the API key."
		: detail.trim();
	// The hint for an unknown key does not depend on provider auth facts: the
	// saved transcript error carries none, the live error does, and when the
	// two read differently the chat showed both (measured live, Build 25).
	const guidance = unknownKey
		? "Check the API key in Settings → Providers, then try again."
		: resolveCredentialFailureHint(providerId, providerAuth);
	// Text that already ends in a hint is not given a second one.
	const looksCredentialRelated =
		(!description || isCredentialFailure(description)) &&
		!/then try again\.?$/i.test(description);
	return [
		description
			? description.startsWith("The run failed")
				? description
				: `The run failed: ${description}`
			: "The run failed before a response was produced.",
		looksCredentialRelated && !description.includes(guidance) ? guidance : "",
	]
		.filter(Boolean)
		.join(" ");
}

export type RunFailureText = {
	/** What the person reads first. */
	message: string;
	/** The raw technical text, shown only behind a "Details" disclosure. */
	details?: string;
};

const RUN_FAILED_PREFIX = /^The run failed:?\s*/;

// Order matters: the first match wins. Credential failures (401, "API key
// expired") are deliberately not in this list; formatRunError already adds
// specific guidance for them.
const PLAIN_FAILURES: Array<{ test: RegExp; plain: string }> = [
	{
		test: /entire reply limit on hidden thinking|used its entire reply limit/i,
		plain:
			"The local model used its full reply limit on hidden thinking without writing an answer. Try again, or switch to a cloud model.",
	},
	{
		test: /local reasoning budget|stuck in a thinking loop|repeated itself while thinking|reasoning_budget_exceeded|reasoning_repetition/i,
		plain:
			"The local model got stuck thinking without producing an answer. Try again, or switch to a faster model.",
	},
	{
		test: /socket connection was closed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|verbose: ?true|network (error|connection)|unable to connect|connection (was )?(lost|closed|reset)/i,
		plain:
			"The connection to the model provider dropped before an answer came back. Check your internet connection, then send the message again.",
	},
	{
		// OpenRouter routing removed every endpoint (bug 6). Before the 50x/404
		// rules so it is not read as a provider outage or a missing model.
		test: /removed during routing|Filter by \w+|failed_routing_step|no endpoints found (after filtering|matching your (data|privacy) polic)/i,
		plain:
			"OpenRouter found no provider for this model that fits your provider settings (preferred providers, failover, data policy). The model is still available: try again, allow failover in Routing settings, or continue with another model.",
	},
	{
		// An upstream provider failed inside an otherwise successful (HTTP 200)
		// stream, e.g. Google Vertex "Publisher model ... was not found" (bug 7).
		test: /publisher model|project does not have access/i,
		plain:
			"The provider OpenRouter picked for this model failed on its side. Try again (OpenRouter may pick another provider), or continue with another model.",
	},
	{
		test: /ETIMEDOUT|timed? ?out|deadline exceeded/i,
		plain:
			"The model provider took too long to answer. Send the message again, or pick a different model.",
	},
	{
		test: /\b402\b|insufficient (credit|funds)|out of credits?|payment required/i,
		plain:
			"The model provider says the account is out of credit. Add credit with the provider (for OpenRouter, at openrouter.ai), then try again.",
	},
	{
		test: /\b429\b|rate.?limit|too many requests/i,
		plain:
			"The model provider is limiting requests right now. Wait a minute and try again, or switch to another model.",
	},
	{
		test: /\b50[0-4]\b|internal server error|bad gateway|service unavailable|overloaded|upstream error/i,
		plain:
			"The model provider had a problem on its side. Try again in a moment, or pick another model.",
	},
	{
		test: /exceeded maxIterations\s*\(\d+\)/i,
		plain:
			'Hit the step safety limit for this run. Send "continue" to pick up where it stopped, or switch to a cloud model for bigger tasks.',
	},
	{
		test: /context.{0,20}(length|window|limit)|maximum context|too many tokens|prompt is too long/i,
		plain:
			"This chat reached the model's context limit. Compact the chat or switch to a model with a larger window, then try again.",
	},
	{
		test: /\b404\b|model.{0,20}not found|no such model/i,
		plain:
			"That model could not be found on the provider. Pick another model or refresh your local server.",
	},
	{
		test: /\b403\b|forbidden|access denied|permission denied/i,
		plain:
			"The provider denied access for this request. Check your API key permissions or model settings.",
	},
	{
		test: /\b400\b|bad request|invalid_request_error|invalid argument|schema/i,
		plain:
			"The provider rejected the request format (for example, an unsupported option or image). Check Details or try another model.",
	},
	{
		test: /^\s*(Type|Reference|Syntax|Range|Eval|URI)?Error:|^\s*at \S+ \(/m,
		plain:
			"Something went wrong inside the app while running this task. Try again. If it keeps happening, open Details and share them.",
	},
];

/**
 * Turns a developer-style failure into one plain sentence (what failed, what
 * to do) and keeps the raw text for a "Details" disclosure. Text that matches
 * nothing is returned unchanged with no details. Safe to call on text that
 * `formatRunError` already produced, and on its own output.
 */
const LOCAL_LOOPBACK_OFFLINE =
	/ECONNREFUSED|ConnectionRefused|127\.0\.0\.1:(?:1234|8080)|localhost:(?:1234|8080)/i;

export function describeRunFailure(text: string): RunFailureText {
	const raw = text.trim();
	const body = raw.replace(RUN_FAILED_PREFIX, "");
	if (LOCAL_LOOPBACK_OFFLINE.test(body)) {
		return {
			message:
				"The run failed: the local model server is offline or refused the connection. Start the local server or switch to OpenRouter.",
			details: body,
		};
	}
	for (const { test, plain } of PLAIN_FAILURES) {
		if (test.test(body)) {
			return { message: `The run failed: ${plain}`, details: body };
		}
	}
	if (body.includes("\n") || /^\s*[{[]/.test(body) || body.length > 220) {
		return {
			message:
				"The run failed with a technical error from the provider. Open Details to inspect it, or try again.",
			details: body,
		};
	}
	return { message: text };
}
