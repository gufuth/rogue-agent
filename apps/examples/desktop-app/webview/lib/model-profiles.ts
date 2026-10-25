/**
 * Model profile registry for Rogue Agent (MODEL_ENGINE_DIRECTIVE.md, phase 1).
 *
 * Profile IDs are the stable identity that gets persisted. Display names and
 * role text are labels and may change without invalidating saved state. The
 * OpenRouter model id is exact: no free, plus, preview or smaller variant is
 * ever substituted for it.
 *
 * Nothing here has been verified against a live OpenRouter endpoint. Every
 * capability starts as "unverified" with a null date until a keyed live check
 * records otherwise.
 */

export const OPENROUTER_PROVIDER_ID = "openrouter";

export const MODEL_PROFILE_IDS = [
	"kimi-main",
	"qwen-coder",
	"deepseek-reasoning",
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
	verifiedCapabilities: Record<CapabilityKey, VerifiedCapability>;
	supportedSettings: SupportedSettings;
	verification: VerificationStatus;
};

function unverifiedCapabilities(): Record<CapabilityKey, VerifiedCapability> {
	return Object.fromEntries(
		CAPABILITY_KEYS.map((key) => [
			key,
			{ status: "unverified", verifiedAt: null } satisfies VerifiedCapability,
		]),
	) as Record<CapabilityKey, VerifiedCapability>;
}

export const MODEL_PROFILES: readonly ModelProfile[] = [
	{
		profileId: "kimi-main",
		openRouterModelId: "moonshotai/kimi-k2.5",
		displayName: "Kimi - Main Agent",
		role: "Everyday agent. Plans the work, edits files and runs tools. Default for new sessions.",
		verifiedCapabilities: unverifiedCapabilities(),
		supportedSettings: {
			reasoningControl: false,
			temperature: true,
			topP: true,
		},
		verification: "unverified",
	},
	{
		profileId: "qwen-coder",
		openRouterModelId: "qwen/qwen3-coder",
		displayName: "Qwen - Coding Executor",
		role: "Focused code writer. Good for large edits and well-specified implementation work.",
		verifiedCapabilities: unverifiedCapabilities(),
		supportedSettings: {
			reasoningControl: false,
			temperature: true,
			topP: true,
		},
		verification: "unverified",
	},
	{
		profileId: "deepseek-reasoning",
		openRouterModelId: "deepseek/deepseek-v3.2",
		displayName: "DeepSeek - Reasoning and Debugging",
		role: "Careful reasoner. Good for tracing bugs and hard problems. Can run a whole session.",
		verifiedCapabilities: unverifiedCapabilities(),
		supportedSettings: {
			reasoningControl: false,
			temperature: true,
			topP: true,
		},
		verification: "unverified",
	},
];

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
 * Persisted routing choice for new sessions. `profileId` is the stable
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

export type RoutingEvent =
	| {
			type: "session-routed";
			at: string;
			profileId: ModelProfileId | null;
			openRouterModelId: string;
			source: RoutingSource;
	  }
	| {
			type: "model-unavailable";
			at: string;
			openRouterModelId: string;
			/** The request failed; no other model was tried. */
			substituted: false;
			detail: string;
	  };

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
 * Records an explicit user choice. Called only from picker handlers, never
 * from passive prop changes, so opening an old session cannot rewrite it.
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
	profileId: ModelProfileId | null;
	source: RoutingSource;
};

/**
 * Picks provider and model for a NEW session.
 *
 * - An explicit user selection always wins and is returned unchanged,
 *   whichever provider it names.
 * - Without one, OpenRouter with the Kimi profile is the default. A saved
 *   provider/model that was written by setup rather than chosen in the picker
 *   does not override it for OpenRouter.
 * - A saved selection for another provider (set up deliberately) is kept.
 */
export function resolveNewSessionModel(input: {
	routing: SessionRouting | null;
	lastProvider: string;
	lastModelByProvider: Record<string, string>;
}): NewSessionModel {
	const { routing, lastProvider, lastModelByProvider } = input;
	if (routing?.source === "user-selection") {
		return {
			provider: routing.providerId,
			model: routing.openRouterModelId,
			profileId:
				routing.providerId === OPENROUTER_PROVIDER_ID
					? (profileForOpenRouterModelId(routing.openRouterModelId)
							?.profileId ?? null)
					: null,
			source: "user-selection",
		};
	}
	const provider = lastProvider.trim();
	if (provider && provider !== OPENROUTER_PROVIDER_ID) {
		const model = lastModelByProvider[provider];
		if (model) {
			return { provider, model, profileId: null, source: "app-default" };
		}
	}
	const profile = getDefaultProfile();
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
