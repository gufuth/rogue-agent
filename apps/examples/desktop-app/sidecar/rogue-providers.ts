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

/**
 * Vendors Rogue Agent does not offer at all. Anthropic is excluded by product
 * decision: Rogue Agent runs on OpenRouter plus the plain API-key providers it
 * has agreed to, and Anthropic's own API is not one of them. `claude-code` is
 * included because it authenticates with an Anthropic key.
 */
export const BLOCKED_VENDOR_PROVIDER_IDS: ReadonlySet<string> = new Set([
	"anthropic",
	"claude-code",
]);

const HIDDEN_PROVIDER_IDS: ReadonlySet<string> = new Set([
	...CLINE_ACCOUNT_PROVIDER_IDS,
	...SIGN_IN_ONLY_PROVIDER_IDS,
	...BLOCKED_VENDOR_PROVIDER_IDS,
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

/**
 * Model IDs Rogue Agent does not offer. Anthropic's Claude models are excluded
 * by product decision, so they are dropped from the model list even though
 * OpenRouter serves them. Covers both the OpenRouter form
 * (`anthropic/claude-...`) and the dotted vendor form (`anthropic.claude-...`)
 * used by Bedrock and Vertex.
 */
export function isBlockedModelId(modelId: string): boolean {
	// OpenRouter "latest" aliases carry a leading "~" (~anthropic/claude-...);
	// Bedrock cross-region ids carry a region prefix (us.anthropic.claude-...).
	const id = modelId.trim().toLowerCase().replace(/^~/, "");
	return /^(?:[a-z]{2}\.)?anthropic[/.]/.test(id);
}

/**
 * Drops blocked models from a provider model list. The response shape matches
 * getLocalProviderModels: `{ providerId, models }`.
 */
export function withoutBlockedModels<
	T extends { models: Array<{ id: string }> },
>(response: T): T {
	return {
		...response,
		models: response.models.filter((model) => !isBlockedModelId(model.id)),
	};
}
