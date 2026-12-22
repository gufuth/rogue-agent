"use client";

/**
 * Rogue Agent routing engine hook. It OBSERVES the single chat session
 * (status, error, messages, cost) and drives the pure routing controller; it
 * owns no agent loop and no history. A takeover is: stop, build a bounded
 * handoff package, change the session's model, then send the handoff as the
 * next turn of the SAME session.
 */
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type {
	ChatMessage,
	ChatSessionConfig,
	ChatSessionStatus,
} from "@/lib/chat-schema";
import { buildToolPresentation } from "@/components/views/chat/messages/tool-summaries";
import {
	getModelProfile,
	type ModelProfile,
	type ModelProfileId,
	OPENROUTER_PROVIDER_ID,
	profileForOpenRouterModelId,
} from "@/lib/model-profiles";
import { desktopClient } from "@/lib/desktop-client";
import { isLocalProvider, LOCAL_PROVIDER_DEFAULTS } from "@/lib/local-providers";
import {
	type AdvisorOption,
	getEscalationOptions,
	lookupModelGuide,
	matchLiveLocalModelId,
} from "@/lib/model-advisor";
import { classifyRoutingError, describeErrorKind } from "@/lib/routing/error-taxonomy";
import {
	buildHandoffPackage,
	isAppNotePrompt,
	renderHandoffPrompt,
	RETRY_CONTINUATION_PROMPT,
} from "@/lib/routing/handoff";
import {
	type ProviderSignal,
	providerRetryRecoveredNote,
} from "@/lib/routing/provider-signals";
import { createRoutingController } from "@/lib/routing/routing-controller";
import { createRoutingLog } from "@/lib/routing/routing-log";
import { toOpenRouterRouting } from "@/lib/routing/routing-settings";
import { routingSettingsStore } from "@/lib/routing/settings-store";
import { createSidecarRoutingStore } from "@/lib/routing/sidecar-store";
import {
	onBackgroundCapStop,
	setForegroundSpendSession,
} from "@/lib/routing/spend-booking";
import { spendCapState } from "@/lib/routing/spend-cap";
import { formatSpendUsd } from "@/lib/routing/spend-today";
import {
	createSpendLedger,
	onSpendLedgerChange,
	type SpendSnapshot,
} from "@/lib/routing/spend-ledger";
import { detectStall } from "@/lib/routing/stall";
import type {
	ModelRef,
	RoutingEvent,
	RoutingReason,
	RoutingSettings,
} from "@/lib/routing/types";

export type RoutingBanner = {
	kind: "failure" | "stall" | "declined" | "spend" | "info";
	headline: string;
	/** Raw provider text, shown only behind a collapsed "Details" line. */
	details?: string;
	/** Same-model resend offered after a transient error. */
	retry: { delayMs: number } | null;
	candidates: ModelProfile[];
	/** Cross-provider or local escalation choices. */
	escalationOptions?: AdvisorOption[];
};

type Params = {
	sessionId: string | null;
	status: ChatSessionStatus;
	error: string | null;
	/** How the latest turn ended, e.g. "mistake_limit". */
	lastFinishReason?: string | null;
	messages: readonly ChatMessage[];
	config: ChatSessionConfig;
	contextUsed?: number;
	contextWindow?: number | null;
	totalCostUsd: number;
	/** Part of totalCostUsd priced from the catalog (no OpenRouter figure). */
	estimatedCostUsd?: number;
	/**
	 * True while a saved chat is being loaded. The status reads "starting"
	 * then, but nothing is running: the cost that appears is history, not
	 * today's spend (wave 13, item 9).
	 */
	hydrating?: boolean;
	setConfig: Dispatch<SetStateAction<ChatSessionConfig>>;
	providerCredentials?: Record<
		string,
		{ apiKey: string; auth?: ChatSessionConfig["providerAuth"] }
	>;
	sendPrompt: (prompt: string) => Promise<boolean>;
	abort: () => Promise<void>;
	/**
	 * Counts presses of the user's own Stop button (never the app's internal
	 * aborts). A press cancels any pending takeover or retry (wave 14, item 3).
	 */
	userStopGeneration?: number;
	/**
	 * Runtime notices about the model layer: its own request retries and
	 * provider content filters (bugs 5 and 11). Oldest first.
	 */
	providerSignals?: readonly ProviderSignal[];
};

const BUSY: ReadonlySet<ChatSessionStatus> = new Set([
	"starting",
	"running",
	"stopping",
]);

/**
 * True when a tool call in the current turn started and never reported back.
 * Its outcome is unknown, so a resend could run the same command twice.
 */
function toolsInFlightInCurrentTurn(messages: readonly ChatMessage[]): boolean {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (!m) continue;
		if (m.role === "user") return false;
		if (m.role === "tool" && buildToolPresentation(m).inProgress) return true;
	}
	return false;
}

function browserStorage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

function makeEngine(getSettings: () => RoutingSettings) {
	const log = createRoutingLog({
		store: createSidecarRoutingStore({ storage: browserStorage() }),
	});
	const controller = createRoutingController({ log, settings: getSettings });
	const ledger = createSpendLedger({ storage: browserStorage(), shared: true });
	return { log, controller, ledger };
}

export function useRoutingEngine(params: Params) {
	const {
		sessionId,
		status,
		error,
		lastFinishReason,
		messages,
		config,
		totalCostUsd,
		estimatedCostUsd,
		hydrating,
		providerSignals,
	} = params;
	const settings = useSyncExternalStore(
		routingSettingsStore.subscribe,
		routingSettingsStore.get,
		routingSettingsStore.serverSnapshot,
	);
	const settingsRef = useRef(settings);
	settingsRef.current = settings;
	const [events, setEvents] = useState<RoutingEvent[]>([]);
	const [banner, setBanner] = useState<RoutingBanner | null>(null);
	const [spend, setSpend] = useState<SpendSnapshot | null>(null);

	const engineRef = useRef<ReturnType<typeof makeEngine> | null>(null);
	if (!engineRef.current)
		engineRef.current = makeEngine(() => settingsRef.current);
	const { log, controller, ledger } = engineRef.current;

	// A spend banner describes the limit in force when it appeared. Settings
	// writes the store directly, so watch the limit here: when it changes and
	// there is room again, the banner is stale and goes away without Dismiss.
	const dailyLimitNow = settings.dailySpendLimitUsd;
	useEffect(() => {
		const blocked =
			dailyLimitNow !== null &&
			spendCapState(ledger.snapshot().todayUsd, dailyLimitNow) !== "ok";
		if (!blocked) {
			setBanner((cur) => (cur?.kind === "spend" ? null : cur));
		}
	}, [dailyLimitNow, ledger]);

	const enabled = config.provider === OPENROUTER_PROVIDER_ID;
	const current: ModelRef = useMemo(
		() => ({
			providerId: config.provider,
			modelId: config.model,
			profileId: profileForOpenRouterModelId(config.model)?.profileId ?? null,
		}),
		[config.provider, config.model],
	);
	const currentRef = useRef(current);
	currentRef.current = current;
	const paramsRef = useRef(params);
	paramsRef.current = params;

	const refreshEvents = useCallback(() => {
		const id = paramsRef.current.sessionId;
		if (id) setEvents(log.events(id));
	}, [log]);

	// Internal aborts (takeover, spend stop) must not look like a user Stop.
	const internalAbortRef = useRef(false);
	const pendingSendRef = useRef<{
		prompt: string;
		model: string;
		stopGeneration: number;
		/** Wave 15 (B2): the chat the takeover started in. */
		sessionId: string;
	} | null>(null);
	const takeoverGenRef = useRef(0);
	// Wave 15 (B5): a handoff the runtime did not accept, kept until it is sent.
	const unsentHandoffRef = useRef<{ prompt: string; sessionId: string } | null>(
		null,
	);
	const userStopGeneration = params.userStopGeneration ?? 0;
	const userStopGenRef = useRef(userStopGeneration);
	userStopGenRef.current = userStopGeneration;
	const handledErrorRef = useRef<string | null>(null);
	const stallFlaggedRef = useRef<string | null>(null);
	const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const localRetryStartingSessionRef = useRef<string | null>(null);

	// Provider request preferences travel with the session config.
	const routing = useMemo(() => toOpenRouterRouting(settings), [settings]);
	const { setConfig } = params;
	const haveRouting = (
		config.providerConfig as { openRouterRouting?: unknown } | undefined
	)?.openRouterRouting;
	useEffect(() => {
		if (!enabled) return;
		if (
			JSON.stringify(haveRouting ?? null) === JSON.stringify(routing ?? null)
		) {
			return;
		}
		setConfig((prev) => {
			const rest = { ...(prev.providerConfig ?? {}) } as Record<
				string,
				unknown
			>;
			delete rest.openRouterRouting;
			const next = routing ? { ...rest, openRouterRouting: routing } : rest;
			return {
				...prev,
				providerConfig: Object.keys(next).length > 0 ? next : undefined,
			};
		});
	}, [enabled, haveRouting, routing, setConfig]);

	// Load durable history for the session and record how it was routed.
	useEffect(() => {
		if (!sessionId) {
			setEvents([]);
			return;
		}
		let live = true;
		void log.hydrate(sessionId).then((loaded) => {
			if (!live) return;
			if (!loaded.some((e) => e.type === "session-routed")) {
				// Logged as the application default unless the session opened on
				// a model the user picked before the first message.
				const appDefault = getModelProfile(
					settingsRef.current.appDefaultProfileId,
				);
				const isDefault =
					appDefault?.openRouterModelId === currentRef.current.modelId;
				controller.recordRouted(
					sessionId,
					currentRef.current,
					isDefault ? "app_default" : "user_selected",
				);
			}
			setEvents(log.events(sessionId));
		});
		return () => {
			live = false;
		};
	}, [controller, log, sessionId]);

	// A new user message starts (or repeats) a request.
	const lastUser = useMemo(() => {
		for (let i = messages.length - 1; i >= 0; i--) {
			const m = messages[i];
			if (m?.role === "user") return m;
		}
		return undefined;
	}, [messages]);
	// Keyed on the message id: re-rendering with the same message must never
	// re-begin the request, because beginning one clears a pressed Stop.
	const beganRef = useRef<string | null>(null);
	const lastUserId = lastUser?.id;
	const lastUserContent = lastUser?.content;
	useEffect(() => {
		if (
			!sessionId ||
			lastUserId === undefined ||
			lastUserContent === undefined
		) {
			return;
		}
		const key = `${sessionId}:${lastUserId}`;
		if (beganRef.current === key) return;
		beganRef.current = key;
		// The app's own retry resend continues the same request. Beginning a new
		// one here reset the retry count, so automatic retry could loop (bug 10).
		// A handoff note continues it too: beginning a new request there reset
		// the tried models and the one-automatic-takeover limit.
		if (isAppNotePrompt(lastUserContent)) return;
		controller.beginRequest(sessionId, lastUserContent);
		if (!pendingSendRef.current) internalAbortRef.current = false;
	}, [controller, lastUserContent, lastUserId, sessionId]);

	const clearRetryTimer = useCallback(() => {
		if (retryTimerRef.current) {
			clearTimeout(retryTimerRef.current);
			retryTimerRef.current = null;
		}
	}, []);

	const toHandoffMessages = useCallback(
		() =>
			paramsRef.current.messages.map((m) => ({
				id: m.id,
				role: m.role,
				content: m.content,
				...(m.images ? { images: m.images } : {}),
				...(m.meta
					? {
							meta: {
								toolName: m.meta.toolName,
								toolCallId: m.meta.toolCallId,
								hookEventName: m.meta.hookEventName,
								toolOutput: m.meta.toolOutput,
							},
						}
					: {}),
			})),
		[],
	);

	// One check for every way a message can reach the model. The Send button,
	// a retry and a hand-off to another model all ask it, so none can go around
	// the daily limit. It reads the ledger now, not a value from an earlier render.
	const spendGateBlocks = useCallback(() => {
		const limit = settingsRef.current.dailySpendLimitUsd;
		if (limit === null) return false;
		const today = ledger.snapshot().todayUsd;
		const cap = spendCapState(today, limit);
		if (cap === "ok") return false;
		setBanner({
			kind: "spend",
			headline:
				cap === "near"
					? `Close to your daily limit (${formatSpendUsd(today)} of ${formatSpendUsd(limit)}), so no new work was started. Raise the limit in Settings > Routing to keep going.`
					: `Daily spending limit reached (${formatSpendUsd(today)} of ${formatSpendUsd(limit)}). Nothing was sent. Raise the limit in Settings > Routing to keep going.`,
			retry: null,
			candidates: [],
		});
		return true;
	}, [ledger]);

	const takeOver = useCallback(
		async (
			profileId: ModelProfileId,
			reason: RoutingReason = "manual",
			initiator: "user" | "auto" = "user",
			note?: string,
		) => {
			const p = paramsRef.current;
			const profile = getModelProfile(profileId);
			if (!p.sessionId || !profile) return false;
			const from = currentRef.current;
			const to: ModelRef = {
				providerId: from.providerId,
				modelId: profile.openRouterModelId,
				profileId: profile.profileId,
			};
			clearRetryTimer();
			// Captured before the abort: a Stop pressed from here on cancels this.
			const stopGenerationAtSchedule = userStopGenRef.current;
			if (BUSY.has(p.status)) {
				internalAbortRef.current = true;
				await p.abort();
			}
			if (userStopGenRef.current !== stopGenerationAtSchedule) {
				internalAbortRef.current = false;
				return false;
			}
			const imageSupport = profile.verifiedCapabilities.imageInput.status;
			const result = controller.beginTakeover({
				sessionId: p.sessionId,
				from,
				to,
				reason,
				initiator,
				...(p.totalCostUsd > 0
					? {
							usage: {
								costUsd: p.totalCostUsd,
								costKind:
									(p.estimatedCostUsd ?? 0) > 0
										? ("estimated" as const)
										: ("confirmed" as const),
							},
						}
					: {}),
				handoff: {
					messages: toHandoffMessages(),
					workspaceRoot: p.config.workspaceRoot,
					cwd: p.config.cwd,
					authority: {
						autoApproveTools: Boolean(p.config.autoApproveTools),
						mode: p.config.mode,
					},
					targetAcceptsImages:
						imageSupport === "verified"
							? true
							: imageSupport === "unsupported"
								? false
								: undefined,
				},
			});
			refreshEvents();
			if (!result.allowed) {
				internalAbortRef.current = false;
				setBanner({
					kind: "info",
					headline:
						result.why === "cancelled"
							? "Not switching models: the task was stopped."
							: "Not switching again automatically for the same request.",
					retry: null,
					candidates: [],
				});
				return false;
			}
			pendingSendRef.current = {
				prompt: result.prompt,
				model: profile.openRouterModelId,
				stopGeneration: stopGenerationAtSchedule,
				sessionId: p.sessionId,
			};
			setBanner({
				kind: "info",
				headline: `Continuing with ${profile.displayName}.${note ? ` ${note}` : ""}`,
				retry: null,
				candidates: [],
			});
			p.setConfig((prev) => ({
				...prev,
				provider: OPENROUTER_PROVIDER_ID,
				baseUrl: undefined,
				model: profile.openRouterModelId,
			}));
			return true;
		},
		[clearRetryTimer, controller, refreshEvents, toHandoffMessages],
	);

	const takeOverTarget = useCallback(
		async (
			option: AdvisorOption,
			reason: RoutingReason = "manual",
		) => {
			const p = paramsRef.current;
			if (!p.sessionId) return false;
			const originSessionId = p.sessionId;
			const takeoverGen = ++takeoverGenRef.current;
			const isStale = (stopGen: number) =>
				takeoverGen !== takeoverGenRef.current ||
				paramsRef.current.sessionId !== originSessionId ||
				userStopGenRef.current !== stopGen;
			const from = currentRef.current;
			const nextProfileId =
				option.providerId === OPENROUTER_PROVIDER_ID
					? (profileForOpenRouterModelId(option.modelId)?.profileId ?? null)
					: null;
			const to: ModelRef = {
				providerId: option.providerId,
				modelId: option.modelId,
				profileId: nextProfileId,
			};
			clearRetryTimer();
			const stopGenerationAtSchedule = userStopGenRef.current;
			if (BUSY.has(p.status)) {
				internalAbortRef.current = true;
				await p.abort();
				if (isStale(stopGenerationAtSchedule)) {
					internalAbortRef.current = false;
					return false;
				}
				if (BUSY.has(paramsRef.current.status)) {
					internalAbortRef.current = false;
					setBanner({
						kind: "failure",
						headline:
							"Could not stop the current turn to switch models. Wait for it to finish or press Stop, then try again.",
						retry: null,
						candidates: [],
					});
					return false;
				}
			}
			if (isStale(stopGenerationAtSchedule)) {
				internalAbortRef.current = false;
				return false;
			}
			if (from.providerId === "lmstudio" && option.providerId !== "lmstudio") {
				await desktopClient.unloadLocalProvider("lmstudio").catch(() => undefined);
			} else if (from.providerId === "strata" && option.providerId !== "strata") {
				await desktopClient.stopLocalProvider("strata").catch(() => undefined);
			}
			if (isStale(stopGenerationAtSchedule)) {
				internalAbortRef.current = false;
				return false;
			}
			let resolvedModelId = option.modelId;
			let resolvedBaseUrl =
				option.baseUrl ??
				(option.providerId === "lmstudio" || option.providerId === "strata"
					? LOCAL_PROVIDER_DEFAULTS[option.providerId].baseUrl
					: undefined);
			if (option.providerId === "lmstudio" || option.providerId === "strata") {
				const startRes = await desktopClient
					.startLocalProvider(option.providerId)
					.catch(() => null);
				if (isStale(stopGenerationAtSchedule)) {
					internalAbortRef.current = false;
					return false;
				}
				if (!startRes?.ok || !startRes?.online) {
					internalAbortRef.current = false;
					setBanner({
						kind: "failure",
						headline: `Could not start ${option.displayName}. Check that your local server is available and try again.`,
						retry: null,
						candidates: [],
					});
					return false;
				}
				if (startRes.baseUrl) resolvedBaseUrl = startRes.baseUrl;
				if (startRes.models?.length) {
					resolvedModelId =
						matchLiveLocalModelId(option.modelId, startRes.models) ??
						startRes.models.find((m) => m.loaded)?.id ??
						startRes.models[0]?.id ??
						option.modelId;
				}
			}
			const resolvedTo: ModelRef = { ...to, modelId: resolvedModelId };
			const guide = lookupModelGuide(option.providerId, resolvedModelId);
			const prompt = renderHandoffPrompt(
				buildHandoffPackage({
					messages: toHandoffMessages(),
					from,
					to: resolvedTo,
					reason,
					workspaceRoot: paramsRef.current.config.workspaceRoot,
					cwd: paramsRef.current.config.cwd,
					authority: {
						autoApproveTools: Boolean(paramsRef.current.config.autoApproveTools),
						mode: paramsRef.current.config.mode,
					},
					targetAcceptsImages: guide?.supportsImages,
				}),
			);
			controller.recordUserSwitch(originSessionId, from, resolvedTo);
			refreshEvents();
			pendingSendRef.current = {
				prompt,
				model: resolvedModelId,
				stopGeneration: stopGenerationAtSchedule,
				sessionId: originSessionId,
			};
			setBanner({
				kind: "info",
				headline: `Continuing with ${option.displayName} (${option.tierLabel}).`,
				retry: null,
				candidates: [],
			});
			const creds = paramsRef.current.providerCredentials?.[option.providerId];
			paramsRef.current.setConfig((prev) => ({
				...prev,
				provider: option.providerId,
				baseUrl: resolvedBaseUrl,
				model: resolvedModelId,
				apiKey: creds ? creds.apiKey : "",
				providerAuth: creds ? creds.auth : undefined,
			}));
			return true;
		},
		[clearRetryTimer, controller, refreshEvents, toHandoffMessages],
	);

	// Send the handoff once the session is idle on the new model.
	const { sendPrompt } = params;
	useEffect(() => {
		const pending = pendingSendRef.current;
		if (!pending || config.model !== pending.model || BUSY.has(status)) return;
		pendingSendRef.current = null;
		internalAbortRef.current = false;
		// The takeover belongs to the chat it started in (wave 15, B2).
		if (pending.sessionId !== paramsRef.current.sessionId) return;
		// The user pressed Stop after this takeover was scheduled.
		if (pending.stopGeneration !== userStopGenRef.current) return;
		if (spendGateBlocks()) return;
		// Wave 15 (B5): keep the handoff until the runtime accepts it.
		unsentHandoffRef.current = {
			prompt: pending.prompt,
			sessionId: pending.sessionId,
		};
		void sendPrompt(pending.prompt).then(
			(accepted) => {
				const kept = unsentHandoffRef.current;
				if (!kept || kept.prompt !== pending.prompt) return;
				if (accepted) {
					unsentHandoffRef.current = null;
					return;
				}
				if (paramsRef.current.sessionId !== kept.sessionId) {
					unsentHandoffRef.current = null;
					return;
				}
				setBanner({
					kind: "failure",
					headline:
						"Switching models did not go through. Your task is unchanged. Try again to send it to the new model.",
					retry: { delayMs: 0 },
					candidates: [],
				});
			},
			() => {
				const kept = unsentHandoffRef.current;
				if (!kept || kept.prompt !== pending.prompt) return;
				if (paramsRef.current.sessionId !== kept.sessionId) {
					unsentHandoffRef.current = null;
					return;
				}
				setBanner({
					kind: "failure",
					headline:
						"Switching models did not go through. Your task is unchanged. Try again to send it to the new model.",
					retry: { delayMs: 0 },
					candidates: [],
				});
			},
		);
	}, [config.model, sendPrompt, spendGateBlocks, status]);

	// A takeover or an unsent handoff never follows the person into another chat.
	useEffect(() => {
		if (pendingSendRef.current && pendingSendRef.current.sessionId !== sessionId) {
			pendingSendRef.current = null;
			internalAbortRef.current = false;
		}
		if (unsentHandoffRef.current && unsentHandoffRef.current.sessionId !== sessionId) {
			unsentHandoffRef.current = null;
		}
	}, [sessionId]);

	// Called with no argument (or a click event) by the button: a user retry.
	// The timer passes "auto" so the log says the app retried (bug 8).
	const retryNow = useCallback(async (initiator?: unknown) => {
		const p = paramsRef.current;
		if (!p.sessionId) return false;
		clearRetryTimer();
		if (spendGateBlocks()) return false;
		const unsent = unsentHandoffRef.current;
		if (unsent && unsent.sessionId === p.sessionId) {
			setBanner(null);
			const accepted = await p.sendPrompt(unsent.prompt);
			if (accepted) {
				unsentHandoffRef.current = null;
			} else {
				setBanner({
					kind: "failure",
					headline:
						"Switching models did not go through. Your task is unchanged. Try again to send it to the new model.",
					retry: { delayMs: 0 },
					candidates: [],
				});
			}
			return accepted;
		}
		const activeProvider = currentRef.current.providerId.trim().toLowerCase();
		if (activeProvider === "lmstudio" || activeProvider === "strata") {
			const originSessionId = p.sessionId;
			if (localRetryStartingSessionRef.current === originSessionId) return false;
			const stopGen = userStopGenRef.current;
			localRetryStartingSessionRef.current = originSessionId;
			const isStaleRetryContext = () =>
				paramsRef.current.sessionId !== originSessionId ||
				userStopGenRef.current !== stopGen ||
				currentRef.current.providerId.trim().toLowerCase() !== activeProvider ||
				BUSY.has(paramsRef.current.status);
			try {
				const health = await desktopClient
					.checkLocalProviderHealth({
						providerId: activeProvider,
						baseUrl: LOCAL_PROVIDER_DEFAULTS[activeProvider].baseUrl,
					})
					.catch(() => ({ online: false }));
				if (isStaleRetryContext()) {
					return false;
				}
				if (!health.online) {
					setBanner({
						kind: "info",
						headline: `Starting ${LOCAL_PROVIDER_DEFAULTS[activeProvider].shortLabel}…`,
						retry: null,
						candidates: [],
					});
					const started = await desktopClient
						.startLocalProvider(activeProvider)
						.catch((err) => ({
							ok: false,
							online: false,
							error: err instanceof Error ? err.message : String(err),
						}));
					if (isStaleRetryContext()) {
						return false;
					}
					if (!started.online) {
						setBanner({
							kind: "failure",
							headline:
								started.error ||
								`Could not start ${LOCAL_PROVIDER_DEFAULTS[activeProvider].shortLabel}. Start it manually or switch to OpenRouter.`,
							retry: { delayMs: 0 },
							candidates: [],
							escalationOptions: getEscalationOptions(
								activeProvider,
								currentRef.current.modelId,
								"failure",
							),
						});
						return false;
					}
				}
			} finally {
				if (localRetryStartingSessionRef.current === originSessionId) {
					localRetryStartingSessionRef.current = null;
				}
			}
		}
		const r = controller.recordRetryStarted(
			paramsRef.current.sessionId,
			currentRef.current,
			initiator === "auto" ? "auto" : "user",
		);
		refreshEvents();
		if (!r.allowed) return false;
		setBanner(null);
		return paramsRef.current.sendPrompt(RETRY_CONTINUATION_PROMPT);
	}, [clearRetryTimer, controller, refreshEvents, spendGateBlocks]);

	// A new run has started, so a failure, "continuing with" or decline banner
	// no longer describes the session (they used to stay until Dismiss, and
	// hid "Continue with another model" under the next answer: bug 13). Any
	// pending automatic resend is dropped too: the user already moved on.
	useEffect(() => {
		if (status !== "running") return;
		if (internalAbortRef.current || pendingSendRef.current) return;
		clearRetryTimer();
		setBanner((b) =>
			b && (b.kind === "failure" || b.kind === "info" || b.kind === "declined")
				? null
				: b,
		);
	}, [clearRetryTimer, status]);

	useEffect(() => {
		if (status !== "completed") return;
		setBanner((b) => (b && b.kind === "stall" ? null : b));
	}, [status]);

	// Runtime notices: the SDK's own retries and provider content filters.
	// Each signal is handled once (ids only grow within a chat session hook).
	const lastSignalIdRef = useRef(0);
	const failedAttemptsRef = useRef<{
		sessionId: string;
		count: number;
		intervalsMs: number[];
	} | null>(null);
	useEffect(() => {
		if (!enabled || !sessionId || !providerSignals) return;
		let logged = false;
		for (const signal of providerSignals) {
			if (signal.id <= lastSignalIdRef.current) continue;
			lastSignalIdRef.current = signal.id;
			if (signal.sessionId !== sessionId) continue;
			if (signal.kind === "retries") {
				controller.recordProviderAttempts(
					sessionId,
					currentRef.current,
					{ count: signal.attempts, intervalsMs: signal.intervalsMs },
					signal.outcome,
				);
				failedAttemptsRef.current =
					signal.outcome === "failed"
						? {
								sessionId,
								count: signal.attempts,
								intervalsMs: signal.intervalsMs,
							}
						: null;
				// Build 25: the live "The AI service is busy" line in the run strip is gone
				// once the resend goes through, so a turn that needed it looked
				// like any other. Leave one short note; a failure banner wins.
				if (signal.outcome === "recovered") {
					setBanner((b) =>
						b && b.kind !== "info"
							? b
							: {
									kind: "info",
									headline: providerRetryRecoveredNote(signal.attempts),
									retry: null,
									candidates: [],
								},
					);
				}
				logged = true;
				continue;
			}
			controller.recordProviderFiltered(sessionId, currentRef.current);
			const decision = controller.handleDecline({
				sessionId,
				current: currentRef.current,
				signal: "provider_filter",
			});
			logged = true;
			setBanner({
				kind: "declined",
				headline:
					"The provider's content filter cut this answer short. This is a provider decision, not the model's. You can continue with another model.",
				retry: null,
				candidates: decision.mode === "none" ? [] : decision.candidates,
			});
			if (decision.mode === "auto") {
				void takeOver(decision.target.profileId, "model_declined", "auto");
			}
		}
		if (logged) refreshEvents();
	}, [controller, enabled, providerSignals, refreshEvents, sessionId, takeOver]);

	// Failure handling (case A, and case C when the provider filtered).
	useEffect(() => {
		if (!sessionId) return;
		if (status !== "error" && status !== "failed") return;
		// Fall back to the failure row in the transcript when the session error
		// field is empty, so a failed run still gets its banner.
		let failureText = error;
		if (!failureText) {
			const last = messages[messages.length - 1];
			if (last?.role === "error" && last.content.trim()) {
				failureText = last.content;
			}
		}
		if (!failureText) return;
		if (!enabled) {
			if (!isLocalProvider(config.provider)) return;
			const localKey = `local:${sessionId}:${messages.length}:${failureText}`;
			if (handledErrorRef.current === localKey) return;
			handledErrorRef.current = localKey;
			const classified = classifyRoutingError({
				message: failureText,
				providerId: config.provider,
			});
			setBanner({
				kind: "failure",
				headline: describeErrorKind(classified.kind, config.provider),
				details: failureText,
				retry: { delayMs: 0 },
				candidates: [],
				escalationOptions: getEscalationOptions(
					config.provider,
					config.model,
					"failure",
				),
			});
			return;
		}
		const key = `${sessionId}:${messages.length}:${failureText}`;
		if (handledErrorRef.current === key) return;
		handledErrorRef.current = key;
		const attempts =
			failedAttemptsRef.current?.sessionId === sessionId
				? failedAttemptsRef.current
				: null;
		failedAttemptsRef.current = null;
		const plan = controller.handleFailure({
			sessionId,
			current: currentRef.current,
			error: { message: failureText },
			toolsInFlight: toolsInFlightInCurrentTurn(messages),
			...(attempts
				? {
						providerAttempts: {
							count: attempts.count,
							intervalsMs: attempts.intervalsMs,
						},
					}
				: {}),
		});
		refreshEvents();
		setBanner({
			kind: "failure",
			headline: plan.headline,
			...(plan.details ? { details: plan.details } : {}),
			retry:
				plan.retry?.action === "retry" ? { delayMs: plan.retry.delayMs } : null,
			candidates: plan.takeover.mode === "none" ? [] : plan.takeover.candidates,
		});
		if (plan.takeover.mode === "auto") {
			void takeOver(plan.takeover.target.profileId, "model_declined", "auto");
		} else if (plan.retry?.action === "retry" && plan.retry.automatic) {
			clearRetryTimer();
			retryTimerRef.current = setTimeout(() => {
				if (!controller.isCancelled(sessionId)) void retryNow("auto");
			}, plan.retry.delayMs);
		}
	}, [
		clearRetryTimer,
		controller,
		enabled,
		error,
		messages,
		refreshEvents,
		retryNow,
		sessionId,
		status,
		takeOver,
	]);

	// Poor progress (case B) — runs for both OpenRouter and local providers.
	useEffect(() => {
		const isLocal = isLocalProvider(config.provider);
		if ((!enabled && !isLocal) || !sessionId || status !== "running") return;
		const verdict = detectStall(messages);
		if (!verdict.stalled) return;
		const key = `${sessionId}:${lastUser?.id ?? ""}`;
		if (stallFlaggedRef.current === key) return;
		stallFlaggedRef.current = key;
		if (isLocal) {
			setBanner({
				kind: "stall",
				headline: `${verdict.detail} This model is going in circles — switch and hand off this task cleanly:`,
				retry: null,
				candidates: [],
				escalationOptions: getEscalationOptions(
					config.provider,
					config.model,
					"stall",
				),
			});
			return;
		}
		const decision = controller.handleStall({
			sessionId,
			current: currentRef.current,
			detail: verdict.detail,
		});
		refreshEvents();
		if (decision.mode === "none") return;
		setBanner({
			kind: "stall",
			headline: `${verdict.detail} ${decision.notice}`,
			retry: null,
			candidates: decision.candidates,
		});
		if (decision.mode === "auto") {
			void takeOver(decision.target.profileId, "poor_progress", "auto");
		}
	}, [
		config.model,
		config.provider,
		controller,
		enabled,
		lastUser?.id,
		messages,
		refreshEvents,
		sessionId,
		status,
		takeOver,
	]);

	// Mistake limit: the run ended after repeated recoverable mistakes. Offer
	// another model (or switch, only if automatic takeover is on).
	const mistakeFlaggedRef = useRef<string | null>(null);
	useEffect(() => {
		const isLocal = isLocalProvider(config.provider);
		if ((!enabled && !isLocal) || !sessionId || lastFinishReason !== "mistake_limit") return;
		const key = `${sessionId}:${lastUser?.id ?? ""}`;
		if (mistakeFlaggedRef.current === key) return;
		mistakeFlaggedRef.current = key;
		const detail = "The model stopped after repeated mistakes.";
		if (isLocal) {
			setBanner({
				kind: "stall",
				headline: `${detail} Hand off this task to a stronger model:`,
				retry: null,
				candidates: [],
				escalationOptions: getEscalationOptions(
					config.provider,
					config.model,
					"stall",
				),
			});
			return;
		}
		const decision = controller.handleStall({
			sessionId,
			current: currentRef.current,
			detail,
		});
		refreshEvents();
		setBanner({
			kind: "stall",
			headline: `${detail} ${decision.notice}`,
			retry: null,
			candidates: decision.mode === "none" ? [] : decision.candidates,
		});
		if (decision.mode === "auto") {
			void takeOver(decision.target.profileId, "poor_progress", "auto");
		}
	}, [
		config.model,
		config.provider,
		controller,
		enabled,
		lastFinishReason,
		lastUser?.id,
		refreshEvents,
		sessionId,
		takeOver,
	]);

	// Local context-window pressure watcher (>= 85% of 32K window).
	const contextFlaggedRef = useRef<string | null>(null);
	const contextUsed = params.contextUsed ?? 0;
	const contextWindow = params.contextWindow ?? null;
	useEffect(() => {
		if (!sessionId || status !== "running") return;
		if (!isLocalProvider(config.provider)) return;
		if (!contextWindow || contextWindow <= 0 || contextUsed <= 0) return;
		const ratio = contextUsed / contextWindow;
		if (ratio < 0.85) return;
		const key = `${sessionId}:${lastUser?.id ?? ""}`;
		if (contextFlaggedRef.current === key) return;
		contextFlaggedRef.current = key;
		const pct = Math.min(99, Math.round(ratio * 100));
		const windowK = Math.round(contextWindow / 1000);
		setBanner((cur) =>
			cur && cur.kind === "failure"
				? cur
				: {
						kind: "info",
						headline: `Local memory is ${pct}% full (${windowK}K window). If answers start drifting, hand off cleanly:`,
						retry: null,
						candidates: [],
						escalationOptions: getEscalationOptions(
							config.provider,
							config.model,
							"context",
						),
					},
		);
	}, [
		config.model,
		config.provider,
		contextUsed,
		contextWindow,
		lastUser?.id,
		sessionId,
		status,
	]);

	// Stop: nothing may restart this task (retry, fallback or takeover).
	useEffect(() => {
		if (!sessionId) return;
		if (status !== "cancelled" && status !== "stopping") return;
		if (internalAbortRef.current) return;
		if (controller.isCancelled(sessionId)) return;
		clearRetryTimer();
		pendingSendRef.current = null;
		controller.cancel(sessionId, currentRef.current);
		setBanner(null);
		refreshEvents();
	}, [clearRetryTimer, controller, refreshEvents, sessionId, status]);

	// A user Stop invalidates a pending takeover and retry timer at once, even
	// while the takeover's own abort still holds internalAbortRef (wave 14, 3).
	const seenStopGenRef = useRef(userStopGeneration);
	useEffect(() => {
		if (seenStopGenRef.current === userStopGeneration) return;
		seenStopGenRef.current = userStopGeneration;
		clearRetryTimer();
		pendingSendRef.current = null;
		internalAbortRef.current = false;
		if (sessionId && !controller.isCancelled(sessionId)) {
			controller.cancel(sessionId, currentRef.current);
			setBanner(null);
			refreshEvents();
		}
	}, [clearRetryTimer, controller, refreshEvents, sessionId, userStopGeneration]);

	useEffect(() => clearRetryTimer, [clearRetryTimer]);

	// Calls in other sessions are booked as they finish (spend-booking.ts);
	// refresh the meter whenever the ledger changes.
	useEffect(
		() => onSpendLedgerChange(() => setSpend(ledger.snapshot())),
		[ledger],
	);

	// Live spend and the daily cap. On a session switch the chat hook can
	// still hold the previous session's total for one render; booking it
	// under the new session id would count it twice (bug 17), so an unchanged
	// non-zero total right after a switch is skipped.
	const costOwnerRef = useRef<{ sessionId: string | null; total: number }>({
		sessionId: null,
		total: 0,
	});
	// Lowering the limit mid-run must apply at once, so it is a dependency.
	const dailyLimitUsd = settings.dailySpendLimitUsd;
	const busySeenRef = useRef<Set<string>>(new Set());
	const [spendHistoryNotSaved, setSpendHistoryNotSaved] = useState(false);
	useEffect(() => {
		const owner = costOwnerRef.current;
		const switched = owner.sessionId !== sessionId;
		const stale = switched && totalCostUsd > 0 && totalCostUsd === owner.total;
		costOwnerRef.current = { sessionId, total: totalCostUsd };
		if (!sessionId || stale) {
			setSpend(ledger.snapshot());
			return;
		}
		// A total only counts as today's spend once a run has been seen working
		// in this window. A reopened chat shows its saved history as a jump, and
		// that history has no date, so it must never land on today.
		if (BUSY.has(status) && !hydrating) busySeenRef.current.add(sessionId);
		const snap = ledger.observe(sessionId, totalCostUsd, estimatedCostUsd, {
			live: busySeenRef.current.has(sessionId),
		});
		setSpend(snap);
		setSpendHistoryNotSaved(!ledger.isSaving());
		const limit = settingsRef.current.dailySpendLimitUsd;
		if (limit !== null && snap.todayUsd >= limit && BUSY.has(status)) {
			const res = controller.checkSpend(
				sessionId,
				snap.todayUsd,
				currentRef.current,
			);
			if (res.exceeded) {
				internalAbortRef.current = true;
				// Cleared when the next user request begins (see lastUser effect).
				void paramsRef.current.abort();
				setBanner({
					kind: "spend",
					headline: `Estimated spend today (${formatSpendUsd(snap.todayUsd)}) reached the ${formatSpendUsd(limit)} daily limit. The run was stopped. Raise the limit in Settings > Routing to continue.`,
					retry: null,
					candidates: [],
				});
				refreshEvents();
			}
		}
	}, [
		controller,
		dailyLimitUsd,
		estimatedCostUsd,
		hydrating,
		ledger,
		refreshEvents,
		sessionId,
		status,
		totalCostUsd,
	]);

	// The background cap (spend-booking.ts) stops runs in other sessions; this
	// session is skipped there because the effect above handles it.
	useEffect(() => {
		setForegroundSpendSession(sessionId ?? null);
		return () => setForegroundSpendSession(null);
	}, [sessionId]);
	useEffect(
		() =>
			onBackgroundCapStop((stop) => {
				setBanner((current) =>
					current
						? current
						: {
								kind: "spend",
								headline: `Estimated spend today (${formatSpendUsd(stop.todayUsd)}) reached the ${formatSpendUsd(stop.limitUsd)} daily limit. A run in another chat was stopped. Raise the limit in Settings > Routing to continue.`,
								retry: null,
								candidates: [],
							},
				);
			}),
		[],
	);

	const updateSettings = useCallback(
		(next: RoutingSettings) => {
			routingSettingsStore.set(next);
			// A raised limit re-arms the one-time spend notice for this session.
			const id = paramsRef.current.sessionId;
			if (id) controller.resetSpendNotice(id);
		},
		[controller],
	);

	/** "Continue with another model": offer candidates; the user picks. */
	const offerContinue = useCallback(() => {
		const p = paramsRef.current;
		if (!p.sessionId) return;
		const decision = controller.handleDecline({
			sessionId: p.sessionId,
			current: currentRef.current,
			signal: null,
		});
		refreshEvents();
		setBanner({
			kind: "declined",
			headline: decision.notice,
			retry: null,
			candidates: decision.mode === "none" ? [] : decision.candidates,
		});
	}, [controller, refreshEvents]);

	/**
	 * One click: continue the task with the next model (Qwen, then DeepSeek,
	 * from Kimi), skipping any already tried for this request. There is no
	 * keyword check on the reply, so the app says it cannot be sure the model
	 * declined. Works after Stop too: it is an explicit user action.
	 */
	const continueWithAnotherModel = useCallback(async () => {
		const p = paramsRef.current;
		if (!p.sessionId) return false;
		if (isLocalProvider(p.config.provider)) {
			const options = getEscalationOptions(
				p.config.provider,
				p.config.model,
				"stall",
			);
			const target = options[0];
			if (!target) return false;
			setBanner({
				kind: "declined",
				headline: "Hand off this local task cleanly to another model:",
				retry: null,
				candidates: [],
				escalationOptions: options,
			});
			return true;
		}
		const decision = controller.handleDecline({
			sessionId: p.sessionId,
			current: currentRef.current,
			signal: null,
			// Wave 15 (B3): an explicit click is allowed after Stop; the automatic
			// paths stay blocked.
			explicitUser: true,
		});
		refreshEvents();
		const target =
			decision.mode === "none" ? undefined : decision.candidates[0];
		if (!target) {
			setBanner({
				kind: "declined",
				headline: decision.notice,
				retry: null,
				candidates: [],
			});
			return false;
		}
		// "manual", not "model_declined": nothing showed the answer was a
		// refusal, so the handoff must not tell the next model it was (bug 12).
		return takeOver(target.profileId, "manual", "user", "Switched because you asked.");
	}, [controller, refreshEvents, takeOver]);

	/**
	 * Picker change mid-session: record who changed the model and when. Called
	 * only from the picker handlers, never for takeovers (those log themselves).
	 */
	const noteUserModelSelection = useCallback(
		(nextProvider: string, nextModel: string) => {
			const p = paramsRef.current;
			const previous = currentRef.current;
			if (
				!p.sessionId ||
				(previous.providerId === nextProvider && previous.modelId === nextModel)
			) {
				return;
			}
			controller.recordUserSwitch(p.sessionId, previous, {
				providerId: nextProvider,
				modelId: nextModel,
				profileId:
					nextProvider === OPENROUTER_PROVIDER_ID
						? (profileForOpenRouterModelId(nextModel)?.profileId ?? null)
						: null,
			});
			refreshEvents();
		},
		[controller, refreshEvents],
	);

	const lastIsAssistant = useMemo(() => {
		for (let i = messages.length - 1; i >= 0; i--) {
			const role = messages[i]?.role;
			if (role === "assistant") return true;
			if (role === "user") return false;
		}
		return false;
	}, [messages]);
	/** Show the takeover button on a finished answer, never while a turn runs. */
	const canContinueElsewhere =
		(enabled || isLocalProvider(config.provider)) &&
		Boolean(sessionId) &&
		lastIsAssistant &&
		!BUSY.has(status);

	const dailyLimit = settings.dailySpendLimitUsd;
	const spendBlocked =
		dailyLimit !== null && spend !== null && spend.todayUsd >= dailyLimit;

	return {
		enabled,
		settings,
		updateSettings,
		events,
		banner,
		dismissBanner: () => setBanner(null),
		showNotice: (headline: string) =>
			setBanner({ kind: "info", headline, retry: null, candidates: [] }),
		spend,
		spendBlocked,
		spendGateBlocks,
		spendHistoryNotSaved,
		takeOver,
		takeOverTarget,
		retryNow,
		offerContinue,
		continueWithAnotherModel,
		canContinueElsewhere,
		noteUserModelSelection,
		current,
	};
}
