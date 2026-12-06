/**
 * Model profile registry for Rogue Agent (MODEL_ENGINE_DIRECTIVE.md, phase 1).
 *
 * Profile IDs are the stable identity that gets persisted. Display names and
 * role text are labels and may change without invalidating saved state. The
 * OpenRouter model id is exact: no free, plus, preview or smaller variant is
 * ever substituted for it.
 *
 * Capabilities are "unverified" with a null date unless a keyed live check
 * (LIVE_EVIDENCE.md, 2026-10-25) recorded otherwise. Tool calling, context
 * length, image input and reasoning are marked from that evidence. Streaming,
 * provider failover and refusal behavior are not live-proven and stay
 * unverified.
 */

export const OPENROUTER_PROVIDER_ID = "openrouter";

export const MODEL_PROFILE_IDS = [
	"kimi-main",
	"qwen-coder",
	"deepseek-reasoning",
	// Quality presets (Mo1). Preset-only: not in the three-model list and not
	// part of automatic takeover.
	"preset-best",
	"preset-balanced",
	"preset-budget",
] as const;
export type ModelProfileId = (typeof MODEL_PROFILE_IDS)[number];

export const DEFAULT_PROFILE_ID: ModelProfileId = "kimi-main";

export type CapabilityStatus = "unverified" | "verified" | "unsupported";

export type VerifiedCapability = {
	status: CapabilityStatus;
	/** ISO date of the live check that set `status`; null while unverified. */
	verifiedAt: string | null;
};

export const CAPABILITY_KEYS = [
	"toolCalling",
	"streaming",
	"reasoning",
	"imageInput",
	"longContext",
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

/**
 * Request settings the UI may expose for a profile. `reasoningControl` stays
 * false until the endpoint is shown to honor it, so no control is drawn for a
 * setting the model may ignore. No sampling value (temperature, top_p) is ever
 * forced: the field is absent unless the user sets it.
 */
export type SupportedSettings = {
	reasoningControl: boolean;
	temperature: boolean;
	topP: boolean;
};

export type VerificationStatus = "unverified" | "verified";

export type ModelProfile = {
	profileId: ModelProfileId;
	/** Exact OpenRouter model id, sent verbatim in the request body. */
	openRouterModelId: string;
	displayName: string;
	/** Plain-language role text shown in the picker. */
	role: string;
	/** Plain-words hover text for the model list. One place, keyed by profile. */
	tooltip: string;
	verifiedCapabilities: Record<CapabilityKey, VerifiedCapability>;
	supportedSettings: SupportedSettings;
	verification: VerificationStatus;
	/** Set on the three quality-preset profiles only. */
	preset?: QualityPresetId;
	/** USD per million tokens, read from OpenRouter's model list on 2026-11-03. */
	pricePerMillion?: { input: number; output: number };
};

export type QualityPresetId = "best" | "balanced" | "budget";

function unverifiedCapabilities(): Record<CapabilityKey, VerifiedCapability> {
	return Object.fromEntries(
		CAPABILITY_KEYS.map((key) => [
			key,
			{ status: "unverified", verifiedAt: null } satisfies VerifiedCapability,
		]),
	) as Record<CapabilityKey, VerifiedCapability>;
}

export const LIVE_CHECK_DATE = "2026-10-25";

function live(
	status: "verified" | "unsupported",
): VerifiedCapability {
	return { status, verifiedAt: LIVE_CHECK_DATE };
}

function withLive(
	overrides: Partial<Record<CapabilityKey, VerifiedCapability>>,
): Record<CapabilityKey, VerifiedCapability> {
	return { ...unverifiedCapabilities(), ...overrides };
}

/** Hover text for the model list, plain words. Kept here so it follows the profiles. */
const TOOLTIPS = {
	deepseek:
		"Your everyday worker. Fast, cheap, good at code and fixing bugs. Use it for most jobs.",
	kimi: "The main agent (Claude Sonnet 5.5). Steady on big jobs with lots of tools; escalate to openai/gpt-6.1-sol or moonshotai/kimi-k3 if needed.",
	qwen: "The coding specialist (GPT-6 Luna; open-weight parity: qwen/qwen4-35b-a3b). Hand it focused multi-file coding work.",
	mimo: "The cheap backup. Quick for simple jobs, and covers you if another model is down.",
} as const;

export const MODEL_PROFILES: readonly ModelProfile[] = [
	{
		profileId: "kimi-main",
		openRouterModelId: "anthropic/claude-sonnet-5.5",
		displayName: "Claude Sonnet 5.5 - Main Agent",
		role: "Main agent for planning, tool orchestration, and complex edits. Escalation options: openai/gpt-6.1-sol or moonshotai/kimi-k3.",
		tooltip: TOOLTIPS.kimi,
		verifiedCapabilities: withLive({
				toolCalling: live("verified"),
				longContext: live("verified"),
				imageInput: live("verified"),
				reasoning: live("verified"),
			}),
		supportedSettings: {
			reasoningControl: false,
			temperature: true,
			topP: true,
		},
		verification: "unverified",
	},
	{
		profileId: "qwen-coder",
		openRouterModelId: "openai/gpt-6-luna",
		displayName: "GPT-6 Luna - Coding Executor",
		role: "Focused code writer (open-weight parity: qwen/qwen4-35b-a3b). Good for large edits and well-specified implementation work.",
		tooltip: TOOLTIPS.qwen,
		verifiedCapabilities: withLive({
				toolCalling: live("verified"),
				longContext: live("verified"),
				imageInput: live("verified"),
				reasoning: live("verified"),
			}),
		supportedSettings: {
			reasoningControl: false,
			temperature: true,
			topP: true,
		},
		verification: "unverified",
	},
	{
		profileId: "deepseek-reasoning",
		openRouterModelId: "deepseek/deepseek-v4.1-flash",
		displayName: "DeepSeek Flash - Reasoning and Debugging",
		role: "Careful reasoner. Good for tracing bugs and hard problems. Can run a whole session.",
		tooltip: TOOLTIPS.deepseek,
		verifiedCapabilities: withLive({
				toolCalling: live("verified"),
				longContext: live("verified"),
				imageInput: live("unsupported"),
				reasoning: live("verified"),
			}),
		supportedSettings: {
			reasoningControl: false,
			temperature: true,
			topP: true,
		},
		verification: "unverified",
	},
	{
		profileId: "preset-best",
		openRouterModelId: "anthropic/claude-sonnet-5.5",
		displayName: "Claude Sonnet 5.5",
		role: "Best quality, on demand. Escalation options: openai/gpt-6.1-sol or moonshotai/kimi-k3.",
		tooltip: TOOLTIPS.kimi,
		verifiedCapabilities: unverifiedCapabilities(),
		supportedSettings: { reasoningControl: false, temperature: true, topP: true },
		verification: "unverified",
		preset: "best",
		pricePerMillion: { input: 2, output: 10 },
	},
	{
		profileId: "preset-balanced",
		openRouterModelId: "deepseek/deepseek-v4.1-flash",
		displayName: "DeepSeek V4.1 Flash",
		role: "Balanced. The everyday model: fast, cheap, best on small tool tasks.",
		tooltip: TOOLTIPS.deepseek,
		verifiedCapabilities: unverifiedCapabilities(),
		supportedSettings: { reasoningControl: false, temperature: true, topP: true },
		verification: "unverified",
		preset: "balanced",
		pricePerMillion: { input: 0.05, output: 0.5 },
	},
	{
		profileId: "preset-budget",
		openRouterModelId: "xiaomi/mimo-v2.6-flash",
		displayName: "MiMo V2.6 Flash",
		role: "Budget. Cheapest and fastest; fine for simple jobs, weaker on multi-step tool work.",
		tooltip: TOOLTIPS.mimo,
		verifiedCapabilities: unverifiedCapabilities(),
		supportedSettings: { reasoningControl: false, temperature: true, topP: true },
		verification: "unverified",
		preset: "budget",
		pricePerMillion: { input: 0.14, output: 0.28 },
	},
];

/** The three original profiles, shown in the model list. */
export const CORE_PROFILES: readonly ModelProfile[] = MODEL_PROFILES.filter(
	(profile) => !profile.preset,
);

/** Best, Balanced, Budget, in that order. */
export const QUALITY_PRESET_PROFILES: readonly ModelProfile[] = (
	["best", "balanced", "budget"] as const
).map(
	(id) => MODEL_PROFILES.find((profile) => profile.preset === id) as ModelProfile,
);

/** Plain price line shown under a preset. */
export function formatPresetPrice(profile: ModelProfile): string | null {
	const price = profile.pricePerMillion;
	if (!price) return null;
	const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
	return `${money(price.input)} in / ${money(price.output)} out per million tokens`;
}

export function getModelProfile(
	profileId: string | null | undefined,
): ModelProfile | undefined {
	return MODEL_PROFILES.find((profile) => profile.profileId === profileId);
}

export function getDefaultProfile(): ModelProfile {
	const profile = getModelProfile(DEFAULT_PROFILE_ID);
	if (!profile) {
		throw new Error(`Default profile ${DEFAULT_PROFILE_ID} is not registered`);
	}
	return profile;
}

/** Exact-match lookup. A near match (suffix, ":free", different version) is not a match. */
export function profileForOpenRouterModelId(
	modelId: string | null | undefined,
): ModelProfile | undefined {
	return MODEL_PROFILES.find(
		(profile) => profile.openRouterModelId === modelId,
	);
}

// ---------------------------------------------------------------------------
// Routing state

export type RoutingSource = "app-default" | "user-selection";

/**
 * Persisted record of the last picker choice. `profileId` is the stable
 * identity (null when the user picked an OpenRouter model outside the three
 * profiles); `openRouterModelId` is what is actually sent.
 */
export type SessionRouting = {
	schemaVersion: 1;
	providerId: string;
	profileId: ModelProfileId | null;
	openRouterModelId: string;
	source: RoutingSource;
	/** Automatic takeover between profiles. Always off by default. */
	autoTakeover: boolean;
	updatedAt: string;
};

export type { RoutingEvent } from "./routing/types";

export const SESSION_ROUTING_STORAGE_KEY = "rogue.session-routing.v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function defaultSessionRouting(now: Date = new Date()): SessionRouting {
	const profile = getDefaultProfile();
	return {
		schemaVersion: 1,
		providerId: OPENROUTER_PROVIDER_ID,
		profileId: profile.profileId,
		openRouterModelId: profile.openRouterModelId,
		source: "app-default",
		autoTakeover: false,
		updatedAt: now.toISOString(),
	};
}

export function parseSessionRouting(raw: string | null): SessionRouting | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Partial<SessionRouting> | null;
		if (
			!parsed ||
			typeof parsed !== "object" ||
			parsed.schemaVersion !== 1 ||
			typeof parsed.openRouterModelId !== "string" ||
			parsed.openRouterModelId.trim().length === 0
		) {
			return null;
		}
		const profileId = getModelProfile(parsed.profileId)?.profileId ?? null;
		return {
			schemaVersion: 1,
			providerId:
				typeof parsed.providerId === "string" && parsed.providerId
					? parsed.providerId
					: OPENROUTER_PROVIDER_ID,
			profileId,
			openRouterModelId: parsed.openRouterModelId,
			source: parsed.source === "user-selection" ? "user-selection" : "app-default",
			autoTakeover: parsed.autoTakeover === true,
			updatedAt:
				typeof parsed.updatedAt === "string"
					? parsed.updatedAt
					: new Date(0).toISOString(),
		};
	} catch {
		return null;
	}
}

function windowStorage(): StorageLike | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

export function readSessionRouting(
	storage: StorageLike | null = windowStorage(),
): SessionRouting | null {
	if (!storage) return null;
	try {
		return parseSessionRouting(storage.getItem(SESSION_ROUTING_STORAGE_KEY));
	} catch {
		return null;
	}
}

/**
 * Records the last explicit picker choice (a record, not a default: new
 * sessions use the application default). Called only from picker handlers,
 * never from passive prop changes, so opening an old session cannot rewrite it.
 */
export function recordUserSelection(
	providerId: string,
	modelId: string,
	storage: StorageLike | null = windowStorage(),
	now: Date = new Date(),
): SessionRouting | null {
	const routing: SessionRouting = {
		schemaVersion: 1,
		providerId,
		profileId:
			providerId === OPENROUTER_PROVIDER_ID
				? (profileForOpenRouterModelId(modelId)?.profileId ?? null)
				: null,
		openRouterModelId: modelId,
		source: "user-selection",
		autoTakeover: readSessionRouting(storage)?.autoTakeover ?? false,
		updatedAt: now.toISOString(),
	};
	if (!storage) return routing;
	try {
		storage.setItem(SESSION_ROUTING_STORAGE_KEY, JSON.stringify(routing));
	} catch {
		// Persistence is best effort; the in-memory choice still applies.
	}
	return routing;
}

export type NewSessionModel = {
	provider: string;
	model: string;
	profileId: ModelProfileId;
	source: RoutingSource;
};

/**
 * Picks provider and model for a NEW session: always the application default
 * (Kimi unless the user changed it in Settings > Routing).
 *
 * A model picked inside a session belongs to that session. It is stored with
 * the session, so it survives a restart there, but it never leaks into the
 * next new session. The last pick (`recordUserSelection`) is kept only as a
 * record; it is deliberately not an input here.
 */
export function resolveNewSessionModel(input: {
	appDefaultProfileId?: string | null;
} = {}): NewSessionModel {
	const profile =
		getModelProfile(input.appDefaultProfileId) ?? getDefaultProfile();
	return {
		provider: OPENROUTER_PROVIDER_ID,
		model: profile.openRouterModelId,
		profileId: profile.profileId,
		source: "app-default",
	};
}

/**
 * True when the UI may draw a reasoning control for this model. Profiles stay
 * false until verified; non-profile models defer to the catalog flag.
 */
export function shouldShowReasoningControl(
	providerId: string,
	modelId: string,
	catalogSupportsReasoning: boolean | null,
): boolean {
	if (providerId === OPENROUTER_PROVIDER_ID) {
		const profile = profileForOpenRouterModelId(modelId);
		if (profile) {
			return (
				profile.supportedSettings.reasoningControl &&
				catalogSupportsReasoning === true
			);
		}
	}
	return catalogSupportsReasoning === true;
}
