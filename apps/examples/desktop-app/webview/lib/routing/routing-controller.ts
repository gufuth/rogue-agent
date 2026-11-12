/**
 * Routing controller: the decision layer between a failed or stalled turn and
 * the UI. Pure (no React, no network); the session hook feeds it facts and
 * acts on the plan it returns. It owns no agent loop and no history.
 */
import {
	type ClassifiedError,
	classifyRoutingError,
	describeErrorKind,
	type ErrorInput,
} from "./error-taxonomy";
import {
	buildHandoffPackage,
	type HandoffInput,
	type HandoffPackage,
	renderHandoffPrompt,
} from "./handoff";
import { describeAttempts } from "./provider-signals";
import { decideRetry, type RetryDecision } from "./retry-policy";
import type { RoutingLog } from "./routing-log";
import { decideTakeover, type TakeoverDecision } from "./takeover";
import type {
	ModelRef,
	RoutingEvent,
	RoutingInitiator,
	RoutingReason,
	RoutingSettings,
} from "./types";

type RequestState = {
	requestId: string;
	appAttempts: number;
	malformedCount: number;
	autoTakeovers: number;
	tried: Set<string>;
};

type SessionState = {
	cancelled: boolean;
	spendNoticed: boolean;
	request: RequestState | null;
	unavailable: Set<string>;
};

export type FailureFacts = {
	sessionId: string;
	current: ModelRef;
	error: ErrorInput;
	/** A tool call is running or has no reported outcome. */
	toolsInFlight: boolean;
	/**
	 * How many times the model layer sent this request before giving up (its
	 * own SDK retries), when the runtime reported it. Bug 5.
	 */
	providerAttempts?: { count: number; intervalsMs: number[] };
};

export type FailurePlan = {
	classified: ClassifiedError;
	requestId: string;
	retry: RetryDecision | null;
	takeover: TakeoverDecision;
	/** One plain-language line for the banner. */
	headline: string;
	/** The provider's own (redacted) text, for a collapsed "Details" line. */
	details?: string;
};

export type DeclineFacts = {
	sessionId: string;
	/**
	 * Wave 15 (B3): the person clicked "Continue with another model" themselves.
	 * That is allowed after Stop; the automatic paths are not.
	 */
	explicitUser?: boolean;
	current: ModelRef;
	/**
	 * What identified the decline. "refusal_field" = the API returned an
	 * explicit refusal; "provider_filter" = provider moderation/content filter;
	 * null = nothing structural (the user pressed "Continue with another model"
	 * on a response that merely looked like a decline).
	 */
	signal: "refusal_field" | "provider_filter" | null;
};

export type StallFacts = {
	sessionId: string;
	current: ModelRef;
	detail: string;
};

function hash(text: string): string {
	let h = 5381;
	for (let i = 0; i < text.length; i++)
		h = ((h << 5) + h + text.charCodeAt(i)) | 0;
	return (h >>> 0).toString(36);
}

export function createRoutingController(options: {
	log: RoutingLog;
	settings: () => RoutingSettings;
}) {
	const sessions = new Map<string, SessionState>();
	const { log } = options;

	const session = (id: string): SessionState => {
		let state = sessions.get(id);
		if (!state) {
			state = {
				cancelled: false,
				spendNoticed: false,
				request: null,
				unavailable: new Set(),
			};
			sessions.set(id, state);
		}
		return state;
	};
	const request = (id: string): RequestState => {
		const state = session(id);
		if (!state.request) {
			state.request = {
				requestId: `req_${hash(id)}_0`,
				appAttempts: 0,
				malformedCount: 0,
				autoTakeovers: 0,
				tried: new Set(),
			};
		}
		return state.request;
	};

	const emit = (
		sessionId: string,
		type: RoutingEvent["type"],
		fields: {
			previous: ModelRef | null;
			next: ModelRef | null;
			reason: RoutingReason;
			initiator: RoutingInitiator;
			error?: RoutingEvent["error"];
			notice?: string;
			usage?: RoutingEvent["usage"];
		},
	) =>
		log.append({
			type,
			sessionId,
			requestId: request(sessionId).requestId,
			...fields,
		});

	return {
		/**
		 * A user-submitted prompt starts (or repeats) a request. Re-sending the
		 * same text keeps the failure history, so a model already tried for an
		 * unchanged request is not tried again. A new Stop-free start also
		 * clears the cancelled flag.
		 */
		beginRequest(sessionId: string, promptText: string): string {
			const state = session(sessionId);
			state.cancelled = false;
			const normalized = promptText.trim().replace(/\s+/g, " ");
			const requestId = `req_${hash(`${sessionId}:${normalized}`)}`;
			if (state.request?.requestId !== requestId) {
				state.request = {
					requestId,
					appAttempts: 0,
					malformedCount: 0,
					autoTakeovers: 0,
					tried: new Set(),
				};
			}
			return requestId;
		},

		/** Stop pressed: nothing may restart this task until the user sends again. */
		cancel(sessionId: string, current: ModelRef | null): void {
			session(sessionId).cancelled = true;
			emit(sessionId, "cancelled", {
				previous: current,
				next: null,
				reason: "cancelled",
				initiator: "user",
				notice: "Stopped. No retry or model switch will start for this task.",
			});
		},

		isCancelled(sessionId: string): boolean {
			return session(sessionId).cancelled;
		},

		recordRouted(
			sessionId: string,
			model: ModelRef,
			reason: RoutingReason = "app_default",
		) {
			return emit(sessionId, "session-routed", {
				previous: null,
				next: model,
				reason,
				initiator:
					reason === "manual" || reason === "user_selected" ? "user" : "system",
			});
		},

		/**
		 * The user picked a different model in the picker mid-session. The
		 * running history is untouched; only later turns use the new model.
		 */
		recordUserSwitch(sessionId: string, previous: ModelRef, next: ModelRef) {
			return emit(sessionId, "model-switched", {
				previous,
				next,
				reason: "user_selected",
				initiator: "user",
				notice: `You switched from ${previous.modelId} to ${next.modelId}.`,
			});
		},

		handleFailure(facts: FailureFacts): FailurePlan {
			const state = session(facts.sessionId);
			const req = request(facts.sessionId);
			const settings = options.settings();
			const classified = classifyRoutingError(facts.error);
			req.tried.add(facts.current.modelId);
			emit(facts.sessionId, "error-classified", {
				previous: facts.current,
				next: null,
				reason: "infra_failure",
				initiator: "system",
				error: {
					kind: classified.kind,
					message: classified.safeMessage,
					...(classified.status !== undefined
						? { status: classified.status }
						: {}),
				},
			});

			if (classified.kind === "model_not_found") {
				state.unavailable.add(facts.current.modelId);
				emit(facts.sessionId, "model-unavailable", {
					previous: facts.current,
					next: null,
					reason: "model_unavailable",
					initiator: "system",
					notice: `${facts.current.modelId} is unavailable. It was not replaced automatically.`,
				});
			}
			if (classified.kind === "malformed_tool_args") req.malformedCount += 1;
			const sdkAttempts =
				facts.providerAttempts && facts.providerAttempts.count > 1
					? facts.providerAttempts
					: undefined;
			// Logged by recordProviderAttempts when the runtime's notice arrives;
			// used here only so the banner says how often it was already sent.

			const retry =
				classified.transient ||
				classified.kind === "provider_routing" ||
				classified.kind === "auth" ||
				classified.kind === "insufficient_credit"
					? decideRetry({
							error: classified,
							appAttempts: req.appAttempts,
							cancelled: state.cancelled,
							toolsInFlight: facts.toolsInFlight,
							autoRetryEnabled: settings.autoRetryTransient,
							providerAttempts: sdkAttempts?.count,
						})
					: null;
			if (retry?.action === "retry") {
				emit(facts.sessionId, "retry-offered", {
					previous: facts.current,
					next: facts.current,
					reason: "infra_failure",
					initiator: "system",
					notice: retry.message,
				});
			}

			// Takeover is considered when a retry cannot help or this is not an
			// infrastructure error at all. Auth and credit never offer one: another
			// model on the same account fails the same way.
			let reason: Extract<
				RoutingReason,
				| "infra_failure"
				| "poor_progress"
				| "model_declined"
				| "model_unavailable"
			> | null = null;
			let structural = false;
			switch (classified.kind) {
				case "model_not_found":
					reason = "model_unavailable";
					break;
				case "malformed_tool_args":
					reason = req.malformedCount >= 2 ? "poor_progress" : null;
					break;
				case "provider_filtered":
					reason = "model_declined";
					structural = true;
					break;
				// Provider failures always offer another model in the same banner as
				// the retry (bug 4): the runtime has usually resent the request several
				// times already. infra_failure is never auto-eligible, so this is only
				// an offer; nothing switches without the user's click.
				case "provider_unavailable":
				case "network":
				case "rate_limit":
				case "provider_routing":
					reason = "infra_failure";
					break;
				case "unknown":
					reason = "infra_failure";
					break;
				default:
					reason = null;
			}
			const takeover: TakeoverDecision = reason
				? decideTakeover({
						reason,
						currentModelId: facts.current.modelId,
						triedModelIds: [...req.tried],
						unavailableModelIds: [...state.unavailable],
						autoTakeover: settings.autoTakeover,
						cancelled: state.cancelled,
						spendLimitReached: state.spendNoticed,
						structuralSignal: structural,
						autoTakeoversForRequest: req.autoTakeovers,
					})
				: { mode: "none", candidates: [], notice: "" };
			if (takeover.mode === "offer" && reason) {
				emit(facts.sessionId, "takeover-offered", {
					previous: facts.current,
					next: takeover.candidates[0]
						? {
								providerId: facts.current.providerId,
								modelId: takeover.candidates[0].openRouterModelId,
								profileId: takeover.candidates[0].profileId,
							}
						: null,
					reason,
					initiator: "system",
					notice: takeover.notice,
				});
			}
			const headline =
				retry?.action === "stop"
					? retry.message
					: retry?.action === "retry"
						? retry.message
						: classified.kind === "malformed_tool_args" && reason === null
							? "The model sent an invalid tool call. The app asked it to correct this; nothing was run."
							: classified.kind === "unknown"
								? `${describeErrorKind("unknown")} Try again, or continue with another model.`
								: classified.kind === "context_overflow"
									? `${describeErrorKind(classified.kind)} Start a new session, or shorten the task.`
									: describeErrorKind(classified.kind);
			return {
				classified,
				requestId: req.requestId,
				retry,
				takeover,
				headline,
				// Build 25: the raw provider text stays one click away, never in the
				// headline. Not for a rejected key: the plain wording is the whole
				// story there ("User not found." only confuses).
				...(classified.kind !== "auth" && classified.safeMessage
					? { details: classified.safeMessage }
					: {}),
			};
		},

		/**
		 * The runtime (AI SDK) resent a request on its own (bug 5). Logged as
		 * "automatic" so the routing details show every retry, whether the last
		 * attempt worked or the request then failed.
		 */
		recordProviderAttempts(
			sessionId: string,
			model: ModelRef,
			attempts: { count: number; intervalsMs: number[] },
			outcome: "recovered" | "failed",
		) {
			if (attempts.count < 2) return null;
			return emit(sessionId, "provider-retried", {
				previous: model,
				next: model,
				reason: "infra_failure",
				initiator: "auto",
				notice: `${describeAttempts(attempts.count, attempts.intervalsMs)} ${outcome === "failed" ? "Every attempt failed." : "The last attempt worked."}`,
			});
		},

		/**
		 * The provider ended a turn with finish_reason content_filter (bug 11).
		 * Logged as its own event so it is never confused with the model's choice.
		 */
		recordProviderFiltered(sessionId: string, model: ModelRef) {
			return emit(sessionId, "provider-filtered", {
				previous: model,
				next: null,
				reason: "model_declined",
				initiator: "system",
				notice:
					"The provider's content filter cut this answer short (finish reason content_filter). This is a provider decision, not the model's.",
			});
		},

		/** The user (or the app) is about to resend on the same model. */
		recordRetryStarted(
			sessionId: string,
			model: ModelRef,
			initiator: RoutingInitiator,
		) {
			const state = session(sessionId);
			if (state.cancelled) return { allowed: false as const };
			request(sessionId).appAttempts += 1;
			emit(sessionId, "retry-started", {
				previous: model,
				next: model,
				reason: "infra_failure",
				initiator,
			});
			return { allowed: true as const };
		},

		handleDecline(facts: DeclineFacts): TakeoverDecision {
			const state = session(facts.sessionId);
			const req = request(facts.sessionId);
			const settings = options.settings();
			req.tried.add(facts.current.modelId);
			const decision = decideTakeover({
				reason: "model_declined",
				currentModelId: facts.current.modelId,
				triedModelIds: [...req.tried],
				unavailableModelIds: [...state.unavailable],
				autoTakeover: settings.autoTakeover,
				cancelled: state.cancelled && facts.explicitUser !== true,
				spendLimitReached: state.spendNoticed,
				structuralSignal: facts.signal !== null,
				autoTakeoversForRequest: req.autoTakeovers,
			});
			if (decision.mode === "offer") {
				emit(facts.sessionId, "takeover-offered", {
					previous: facts.current,
					next: decision.candidates[0]
						? {
								providerId: facts.current.providerId,
								modelId: decision.candidates[0].openRouterModelId,
								profileId: decision.candidates[0].profileId,
							}
						: null,
					// Nothing structural said "declined": log the user's choice, not a
					// refusal the app cannot see (bug 12).
					reason: facts.signal === null ? "manual" : "model_declined",
					initiator: "system",
					notice: decision.notice,
				});
			}
			return decision;
		},

		handleStall(facts: StallFacts): TakeoverDecision {
			const state = session(facts.sessionId);
			const req = request(facts.sessionId);
			const settings = options.settings();
			const decision = decideTakeover({
				reason: "poor_progress",
				currentModelId: facts.current.modelId,
				triedModelIds: [...req.tried],
				unavailableModelIds: [...state.unavailable],
				autoTakeover: settings.autoTakeover,
				cancelled: state.cancelled,
				spendLimitReached: state.spendNoticed,
				structuralSignal: false,
				autoTakeoversForRequest: req.autoTakeovers,
			});
			if (decision.mode !== "none") {
				emit(facts.sessionId, "takeover-offered", {
					previous: facts.current,
					next: null,
					reason: "poor_progress",
					initiator: "system",
					notice: `${decision.notice} (${facts.detail.slice(0, 120)})`,
				});
			}
			return decision;
		},

		/**
		 * Commit a switch. Returns the handoff prompt to send as the next turn,
		 * or `allowed: false` (and a logged block) when Stop was pressed.
		 */
		beginTakeover(args: {
			sessionId: string;
			from: ModelRef;
			to: ModelRef;
			reason: RoutingReason;
			initiator: RoutingInitiator;
			handoff: Omit<HandoffInput, "from" | "to" | "reason">;
			usage?: RoutingEvent["usage"];
		}):
			| { allowed: true; prompt: string; package: HandoffPackage }
			| { allowed: false; why: string } {
			const state = session(args.sessionId);
			const req = request(args.sessionId);
			if (state.cancelled && args.initiator !== "user") {
				emit(args.sessionId, "takeover-blocked", {
					previous: args.from,
					next: args.to,
					reason: "cancelled",
					initiator: args.initiator,
					notice: "Not switching models: the task was stopped.",
				});
				return { allowed: false, why: "cancelled" };
			}
			if (args.initiator === "auto" && req.autoTakeovers >= 1) {
				emit(args.sessionId, "takeover-blocked", {
					previous: args.from,
					next: args.to,
					reason: args.reason,
					initiator: "auto",
					notice: "Not switching again automatically for the same request.",
				});
				return { allowed: false, why: "auto-limit" };
			}
			// A manual takeover after Stop is an explicit new user action.
			state.cancelled = false;
			const pkg = buildHandoffPackage({
				...args.handoff,
				from: args.from,
				to: args.to,
				reason: args.reason,
			});
			req.tried.add(args.from.modelId);
			if (args.initiator === "auto") req.autoTakeovers += 1;
			emit(args.sessionId, "takeover", {
				previous: args.from,
				next: args.to,
				reason: args.reason,
				initiator: args.initiator,
				...(args.usage ? { usage: args.usage } : {}),
				notice: `Continuing with ${args.to.modelId} (was ${args.from.modelId}).${pkg.notices.length > 1 ? ` ${pkg.notices.slice(1).join(" ")}` : ""}`,
			});
			return { allowed: true, prompt: renderHandoffPrompt(pkg), package: pkg };
		},

		/**
		 * Daily spend ceiling check (todayUsd = all sessions today, estimated).
		 * Logs once per session when first crossed.
		 */
		checkSpend(sessionId: string, costUsd: number, current: ModelRef | null) {
			const limit = options.settings().dailySpendLimitUsd;
			const state = session(sessionId);
			if (limit === null || costUsd < limit)
				return { exceeded: false as const };
			if (!state.spendNoticed) {
				state.spendNoticed = true;
				emit(sessionId, "spend-limit-reached", {
					previous: current,
					next: null,
					reason: "spend_limit",
					initiator: "system",
					usage: { costUsd, costKind: "estimated" },
					notice: `Estimated spend today, $${costUsd.toFixed(2)}, reached the $${limit.toFixed(2)} daily limit. The run was stopped.`,
				});
			}
			return { exceeded: true as const };
		},

		resetSpendNotice(sessionId: string) {
			session(sessionId).spendNoticed = false;
		},

		unavailableModels(sessionId: string): string[] {
			return [...session(sessionId).unavailable];
		},
	};
}

export type RoutingController = ReturnType<typeof createRoutingController>;
