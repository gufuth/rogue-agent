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
	const description = detail.trim();
	const guidance = resolveCredentialFailureHint(providerId, providerAuth);
	const looksCredentialRelated =
		!description || isCredentialFailure(description);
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
		test: /socket connection was closed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|verbose: ?true|network (error|connection)|unable to connect|connection (was )?(lost|closed|reset)/i,
		plain:
			"The connection to the model provider dropped before an answer came back. Check your internet connection, then send the message again. Nothing retries on its own.",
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
		test: /\b50[0-4]\b|bad gateway|service unavailable|overloaded|upstream error/i,
		plain:
			"The model provider had a problem on its side. Try again in a moment, or pick another model.",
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
export function describeRunFailure(text: string): RunFailureText {
	const raw = text.trim();
	const body = raw.replace(RUN_FAILED_PREFIX, "");
	for (const { test, plain } of PLAIN_FAILURES) {
		if (test.test(body)) {
			return { message: `The run failed: ${plain}`, details: body };
		}
	}
	return { message: text };
}
