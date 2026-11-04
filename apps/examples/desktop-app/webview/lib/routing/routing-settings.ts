/**
 * Routing settings persistence and the mapping to the OpenRouter request's
 * provider preferences. Settings live in the webview (like the existing model
 * selection) and are also sent with each session as `providerConfig`.
 */
import { getModelProfile } from "../model-profiles";
import {
	DEFAULT_ROUTING_SETTINGS,
	type OpenRouterProviderSettings,
	type RoutingSettings,
} from "./types";

export const ROUTING_SETTINGS_STORAGE_KEY = "rogue.routing-settings.v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const strings = (value: unknown): string[] =>
	Array.isArray(value)
		? value
				.filter((v): v is string => typeof v === "string")
				.map((v) => v.trim())
				.filter(Boolean)
		: [];

const nonNegative = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;

export function parseRoutingSettings(raw: unknown): RoutingSettings {
	const base = DEFAULT_ROUTING_SETTINGS;
	if (!raw || typeof raw !== "object") return structuredClone(base);
	const r = raw as Record<string, unknown>;
	const p = (
		r.provider && typeof r.provider === "object" ? r.provider : {}
	) as Record<string, unknown>;
	const price = (
		p.maxPrice && typeof p.maxPrice === "object" ? p.maxPrice : null
	) as Record<string, unknown> | null;
	const prompt = nonNegative(price?.prompt);
	const completion = nonNegative(price?.completion);
	const provider: OpenRouterProviderSettings = {
		allowFallbacks:
			typeof p.allowFallbacks === "boolean"
				? p.allowFallbacks
				: base.provider.allowFallbacks,
		dataCollection:
			p.dataCollection === "allow" || p.dataCollection === "deny"
				? p.dataCollection
				: null,
		zdr: p.zdr === true,
		ignore: strings(p.ignore),
		order: strings(p.order),
		maxPrice:
			prompt !== undefined || completion !== undefined
				? {
						...(prompt !== undefined ? { prompt } : {}),
						...(completion !== undefined ? { completion } : {}),
					}
				: null,
	};
	return {
		schemaVersion: 1,
		// Unknown or missing ids fall back to Kimi; nothing else is ever substituted.
		appDefaultProfileId:
			getModelProfile(
				typeof r.appDefaultProfileId === "string" ? r.appDefaultProfileId : null,
			)?.profileId ?? base.appDefaultProfileId,
		// Auto takeover is off unless it was explicitly switched on.
		autoTakeover: r.autoTakeover === true,
		// Absent = the $20/day default; an explicit null means the user removed the cap.
		dailySpendLimitUsd:
			"dailySpendLimitUsd" in r
				? (nonNegative(r.dailySpendLimitUsd) ?? null)
				: base.dailySpendLimitUsd,
		totalBudgetUsd:
			"totalBudgetUsd" in r
				? (nonNegative(r.totalBudgetUsd) ?? null)
				: base.totalBudgetUsd,
		autoRetryTransient: r.autoRetryTransient === true,
		provider,
	};
}

export function readRoutingSettings(
	storage: StorageLike | null,
): RoutingSettings {
	if (!storage) return structuredClone(DEFAULT_ROUTING_SETTINGS);
	try {
		const raw = storage.getItem(ROUTING_SETTINGS_STORAGE_KEY);
		return parseRoutingSettings(raw ? JSON.parse(raw) : null);
	} catch {
		return structuredClone(DEFAULT_ROUTING_SETTINGS);
	}
}

export function writeRoutingSettings(
	storage: StorageLike | null,
	settings: RoutingSettings,
): void {
	if (!storage) return;
	try {
		storage.setItem(ROUTING_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
	} catch {
		// Best effort; the in-memory value still applies.
	}
}

/**
 * The `openRouterRouting` object carried in the session's providerConfig.
 * Always sends `allowFallbacks` (true unless the user turned failover off), so
 * OpenRouter may serve the SAME model from another provider; the model id is
 * never changed and no `models` / `route` list is ever sent.
 */
export function toOpenRouterRouting(
	settings: RoutingSettings,
): Record<string, unknown> {
	const p = settings.provider;
	const out: Record<string, unknown> = {
		allowFallbacks: p.allowFallbacks !== false,
	};
	if (p.dataCollection) out.dataCollection = p.dataCollection;
	if (p.zdr) out.zdr = true;
	if (p.ignore.length) out.ignore = p.ignore;
	if (p.order.length) out.order = p.order;
	if (p.maxPrice) out.maxPrice = p.maxPrice;
	return out;
}

/** True when requests are pinned to exactly this provider (no fallback). */
export function isProviderPinned(
	settings: RoutingSettings,
	providerName: string,
): boolean {
	const wanted = providerName.trim().toLowerCase();
	return (
		settings.provider.allowFallbacks === false &&
		settings.provider.order.length === 1 &&
		settings.provider.order[0].trim().toLowerCase() === wanted
	);
}

/** Pin requests to one OpenRouter provider: it first, and no failover. */
export function pinProvider(
	settings: RoutingSettings,
	providerName: string,
): RoutingSettings {
	return {
		...settings,
		provider: {
			...settings.provider,
			order: [providerName.trim()],
			allowFallbacks: false,
		},
	};
}

/** Undo a pin: clears the preferred list and turns failover back on. */
export function unpinProvider(settings: RoutingSettings): RoutingSettings {
	return {
		...settings,
		provider: { ...settings.provider, order: [], allowFallbacks: true },
	};
}
