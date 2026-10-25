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

export function withoutClineAccountProviders<
	T extends { providers: Array<{ id: string }> },
>(response: T): T {
	return {
		...response,
		providers: response.providers.filter(
			(provider) => !CLINE_ACCOUNT_PROVIDER_IDS.has(provider.id),
		),
	};
}
