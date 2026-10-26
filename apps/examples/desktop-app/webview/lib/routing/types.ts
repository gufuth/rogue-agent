/**
 * Routing types shared by the webview, the sidecar store and the tests.
 * Pure data: no DOM, no Node.
 */
import type { ModelProfileId } from "../model-profiles";

export type ModelRef = {
	providerId: string;
	modelId: string;
	/** Stable profile identity, null for an OpenRouter model outside the three profiles. */
	profileId: ModelProfileId | null;
};

export type RoutingReason =
	| "app_default"
	| "infra_failure"
	| "poor_progress"
	| "model_declined"
	| "model_unavailable"
	| "spend_limit"
	| "user_selected"
	| "manual"
	| "cancelled";

export type RoutingInitiator = "user" | "auto" | "system";

export type RoutingEventType =
	| "session-routed"
	| "error-classified"
	| "retry-offered"
	| "retry-started"
	| "model-unavailable"
	| "takeover-offered"
	| "takeover"
	| "model-switched"
	| "takeover-blocked"
	| "spend-limit-reached"
	| "cancelled"
	/** The model layer resent the request on its own (AI SDK retries). */
	| "provider-retried"
	/** The provider ended a turn with a content filter (finish_reason content_filter). */
	| "provider-filtered";

export type RoutingEvent = {
	schemaVersion: 1;
	id: string;
	type: RoutingEventType;
	/** ISO timestamp. */
	at: string;
	sessionId: string;
	/** Identifies one unchanged user request; shared by every event it causes. */
	requestId: string;
	previous: ModelRef | null;
	next: ModelRef | null;
	reason: RoutingReason;
	initiator: RoutingInitiator;
	usage?: {
		inputTokens?: number;
		outputTokens?: number;
		costUsd?: number;
		/** "estimated" = catalog price x tokens. "confirmed" needs OpenRouter's own usage figure. */
		costKind: "estimated" | "confirmed";
	};
	/** Redacted, truncated. Never a raw provider payload. */
	error?: { kind: string; status?: number; message: string };
	/** Plain-language line shown to the user. */
	notice?: string;
};

/** Where routing events persist. Implementations: sidecar file, local storage, memory. */
export interface RoutingStore {
	append(sessionId: string, event: RoutingEvent): Promise<void>;
	read(sessionId: string): Promise<RoutingEvent[]>;
}

/** Settings the owner controls. Defaults are in `DEFAULT_ROUTING_SETTINGS`. */
export type RoutingSettings = {
	schemaVersion: 1;
	/**
	 * The model every NEW session starts on (stable profile id). A model picked
	 * inside a session applies to that session only; it never changes this.
	 */
	appDefaultProfileId: ModelProfileId;
	/** Automatic takeover for poor progress and structural declines. Off by default. */
	autoTakeover: boolean;
	/** Daily spend ceiling in USD (local day, all sessions); null = no ceiling. Default $20. */
	dailySpendLimitUsd: number | null;
	/** Informational total budget for the key in USD (shown next to lifetime spend). Default $50. */
	totalBudgetUsd: number | null;
	/** One automatic resend after a transient error (after core retries). Off by default. */
	autoRetryTransient: boolean;
	provider: OpenRouterProviderSettings;
};

export type OpenRouterProviderSettings = {
	/** Same-model provider failover. OpenRouter default is on. */
	allowFallbacks: boolean;
	dataCollection: "allow" | "deny" | null;
	zdr: boolean;
	ignore: string[];
	order: string[];
	/** USD per million tokens. */
	maxPrice: { prompt?: number; completion?: number } | null;
};

export const DEFAULT_ROUTING_SETTINGS: RoutingSettings = {
	schemaVersion: 1,
	appDefaultProfileId: "kimi-main",
	autoTakeover: false,
	dailySpendLimitUsd: 20,
	totalBudgetUsd: 50,
	autoRetryTransient: false,
	provider: {
		allowFallbacks: true,
		dataCollection: null,
		zdr: false,
		ignore: [],
		order: [],
		maxPrice: null,
	},
};
