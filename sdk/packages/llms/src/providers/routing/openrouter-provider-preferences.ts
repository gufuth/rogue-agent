/**
 * OpenRouter provider-routing preferences (the request body's `provider`
 * object). Field names follow https://openrouter.ai/docs/features/provider-routing
 * (read 2026-10-25). Not exercised against the live API.
 *
 * Same-model provider failover is OpenRouter's `allow_fallbacks` (default on):
 * the SAME model id is served by another provider. It never changes the model.
 * `privacy` and `maxPrice` settings are honored by emitting them here.
 */
export interface OpenRouterProviderPreferences {
	/** Providers to try first, in order. */
	order?: string[];
	/** Default true. False pins the request to `order`/`only` with no failover. */
	allowFallbacks?: boolean;
	dataCollection?: "allow" | "deny";
	/** Only route to zero-data-retention endpoints. */
	zdr?: boolean;
	only?: string[];
	ignore?: string[];
	requireParameters?: boolean;
	/** USD per million tokens (OpenRouter `max_price`). */
	maxPrice?: { prompt?: number; completion?: number };
}

const stringList = (value: unknown): string[] | undefined => {
	if (!Array.isArray(value)) return undefined;
	const items = value
		.filter((item): item is string => typeof item === "string")
		.map((item) => item.trim())
		.filter(Boolean);
	return items.length > 0 ? items : undefined;
};

const positive = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;

/**
 * Builds the `provider` request object, or undefined when no preference is
 * set so requests stay byte-identical to the unconfigured case.
 */
export function buildOpenRouterProviderBody(
	raw: unknown,
): Record<string, unknown> | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const prefs = raw as Record<string, unknown>;
	const body: Record<string, unknown> = {};
	const order = stringList(prefs.order);
	if (order) body.order = order;
	if (typeof prefs.allowFallbacks === "boolean") {
		body.allow_fallbacks = prefs.allowFallbacks;
	}
	if (prefs.dataCollection === "allow" || prefs.dataCollection === "deny") {
		body.data_collection = prefs.dataCollection;
	}
	if (typeof prefs.zdr === "boolean") body.zdr = prefs.zdr;
	const only = stringList(prefs.only);
	if (only) body.only = only;
	const ignore = stringList(prefs.ignore);
	if (ignore) body.ignore = ignore;
	if (typeof prefs.requireParameters === "boolean") {
		body.require_parameters = prefs.requireParameters;
	}
	if (prefs.maxPrice && typeof prefs.maxPrice === "object") {
		const price = prefs.maxPrice as Record<string, unknown>;
		const prompt = positive(price.prompt);
		const completion = positive(price.completion);
		if (prompt !== undefined || completion !== undefined) {
			body.max_price = {
				...(prompt !== undefined ? { prompt } : {}),
				...(completion !== undefined ? { completion } : {}),
			};
		}
	}
	return Object.keys(body).length > 0 ? body : undefined;
}

/** Merges preferences into a request body without overriding an explicit `provider`. */
export function withOpenRouterProviderPreferences(
	body: Record<string, unknown>,
	raw: unknown,
): Record<string, unknown> {
	const provider = buildOpenRouterProviderBody(raw);
	if (!provider || body.provider !== undefined) return body;
	return { ...body, provider };
}
