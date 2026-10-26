/**
 * Rogue Agent is OpenRouter-primary and has no Cline account. The provider
 * list the app shows must not offer the Cline account-backed providers (they
 * only work after "Sign in to Cline").
 */
export const CLINE_ACCOUNT_PROVIDER_IDS: ReadonlySet<string> = new Set([
	"cline",
	"cline-pass",
	"cline-cloud",
]);

/**
 * Providers whose only way in is a browser sign-in to another vendor's
 * account (ChatGPT subscription, Oracle Code Assist). Rogue Agent is
 * OpenRouter first plus plain API-key providers, so these are not offered.
 */
export const SIGN_IN_ONLY_PROVIDER_IDS: ReadonlySet<string> = new Set([
	"openai-codex",
	"oca",
]);

const HIDDEN_PROVIDER_IDS: ReadonlySet<string> = new Set([
	...CLINE_ACCOUNT_PROVIDER_IDS,
	...SIGN_IN_ONLY_PROVIDER_IDS,
]);

export function withoutClineAccountProviders<
	T extends { providers: Array<{ id: string }> },
>(response: T): T {
	return {
		...response,
		providers: response.providers.filter(
			(provider) => !HIDDEN_PROVIDER_IDS.has(provider.id),
		),
	};
}
