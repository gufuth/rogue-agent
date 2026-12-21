"use client";

import { createSessionCostTotal } from "@/lib/session-cost-total";
import { findTurnAssistantBubbleWithText } from "@/lib/turn-assistant-bubble";
import {
	formatDisplayUserInput,
	type ProviderAuthInfo,
} from "@cline/shared/browser";
import {
	createElement,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	serializeAttachments,
	toChatMessageImages,
} from "@/hooks/chat-session/attachments";
import { getInitialChatConfig } from "@/hooks/chat-session/constants";
import {
	buildToolPayloadString,
	credentialFailureMeta,
	extractAssistantTurnDataFromRpcMessages,
	inferHydratedChatStatus,
	isCredentialFailure,
	makeId,
	mapCloudRuntimeStatus,
	mapSessionRecordStatus,
	normalizeRuntimeConfig,
	resolveCredentialError,
	resolveCredentialFailureHint,
} from "@/hooks/chat-session/helpers";
import { canReplaceFailedTurn } from "@/hooks/chat-session/history-reconciliation";
import type {
	AgentChunkEvent,
	AskQuestionRequestItem,
	ChatApiResult,
	ChatSessionCommandResponse,
	ChatSessionHookEvent,
	ChatTransportState,
	ChatUsageEvent,
	CoreLogChunk,
	ProcessContext,
	PromptInQueue,
	ReasoningDeltaEvent,
	ToolApprovalRequestItem,
	ToolCallEndEvent,
	ToolCallStartEvent,
	ToolCallUpdateEvent,
} from "@/hooks/chat-session/types";
import { toast } from "@/hooks/use-toast";
import {
	type ChatMessage,
	ChatMessageImageSchema,
	ChatMessageMediaSchema,
	type ChatSessionConfig,
	ChatSessionConfigSchema,
	type ChatSessionStatus,
} from "@/lib/chat-schema";
import { humanizeCloudSessionError } from "@/lib/cloud-session-error";
import {
	type CheckpointCompare,
	type CheckpointRestoreMode,
	FILES_RESTORED_TEXT,
	type RestoreJournalEntry,
	reconcileDiffsWithWorkspace,
} from "@/lib/checkpoint-restore";
import { appendCappedCommandOutput } from "@/lib/command-output";
import { desktopClient } from "@/lib/desktop-client";
import {
	isTransportClosedError,
	OUTCOME_UNKNOWN_MESSAGE,
} from "@/lib/transport-errors";
import { imageAttachmentMediaType } from "@/lib/image-attachments";
import {
	describeReasoningRunaway,
	isPlainTextToolCallNotice,
	keepLiveGuardNotices,
	PLAIN_TEXT_TOOL_CALL_STATUS,
	type ReasoningRunawayLive,
	readReasoningRunaway,
} from "@/lib/model-guard-notices";
import {
	describeProviderRetryWait,
	type ProviderRetryCountdown,
	readProviderRetryWait,
} from "@/lib/provider-retry-notice";
import {
	type ProviderSignal,
	readProviderSignal,
} from "@/lib/routing/provider-signals";
import { formatRunError, HUB_INTERRUPTED_MESSAGE_KIND } from "@/lib/run-error";
import {
	buildSessionDiffState,
	EMPTY_DIFF_SUMMARY,
	type SessionDiffSummary,
	type SessionFileDiff,
	type SessionHookEvent,
} from "@/lib/session-diff";
import {
	getSessionMetadataGitBranch,
	type SessionHistoryItem,
	type SessionHistoryStatus,
} from "@/lib/session-history";
import { eventEnvironmentId } from "@/lib/session-identity";
import { readImportedHistorySummaryActivity } from "@/lib/session-import";
import {
	activeSpecialist,
	rulesWithSpecialist,
	specialistsStore,
} from "@/lib/specialists";
import { autoApproveToolsForNewSession } from "@/lib/tool-approval-setting";
import {
	consumeTemporaryForNewSession,
	markTemporarySession,
} from "@/lib/temporary-chat";
import {
	isTaskWorktreePath,
	LOCAL_WORKSPACE_ENVIRONMENT_ID,
	normalizeWorkspacePath,
	readWorkspaceSelectionFromWindow,
	registerHostHomeDirectory,
	registerTaskWorktreeRoot,
} from "@/lib/workspace-paths";

export { DEFAULT_CHAT_CONFIG } from "@/hooks/chat-session/constants";

const MAX_MESSAGES = 800;

/** Successful tool results in the chat, shaped like hook events for diffing. */
function diffEventsFromMessages(
	messages: readonly ChatMessage[],
	sessionId: string,
): SessionHookEvent[] {
	const events: SessionHookEvent[] = [];
	for (const message of messages) {
		if (message.sessionId !== sessionId || message.role !== "tool") {
			continue;
		}
		let payload: {
			toolName?: string;
			input?: unknown;
			result?: unknown;
			isError?: boolean;
		} | null = null;
		try {
			payload = JSON.parse(message.content);
		} catch {
			continue;
		}
		if (!payload?.toolName || payload.result == null || payload.isError) {
			continue;
		}
		events.push({
			hookName: "tool_result",
			toolName: payload.toolName,
			toolInput: payload.input,
			toolOutput: payload.result,
		});
	}
	return events;
}

// How long streamed text/reasoning deltas are buffered before a React commit.
// ~3 frames: fast enough to feel live, slow enough to absorb per-token events.
const STREAM_FLUSH_INTERVAL_MS = 48;

// How long a turn-end canonical history reconcile waits before reading the
// persisted transcript. The runtime's final transcript flush (tool results and
// turn metadata) races the done event by a few milliseconds, so an immediate
// read could catch the file mid-rewrite.
const TURN_END_RECONCILE_DELAY_MS = 250;
const QUEUE_ACKNOWLEDGEMENT_WAIT_MS = 1_000;

const RELEVANT_STREAMS = new Set([
	"chat_text",
	"chat_reasoning",
	"chat_media",
	"chat_queued_prompt_start",
	"chat_tool_call_start",
	"chat_tool_call_update",
	"chat_tool_call_end",
	"chat_core_log",
	"chat_heartbeat",
	"chat_usage",
	"chat_done",
]);

export type LiveTurnPhase =
	| "idle"
	| "booting"
	| "loading_model"
	| "prefilling"
	| "thinking"
	| "tool"
	| "streaming"
	| "awaiting_user";

export type LiveTurnTelemetry = {
	phase: LiveTurnPhase;
	lastEventAt: number;
	turnStartedAt: number | null;
	reasoningChars: number;
	reasoningTokens: number;
	outputChars: number;
	outputTokens: number;
	rollingTps: number | null;
	slowBurstMs: number;
	burstTokens: number;
	lastHeartbeatSource: "openrouter" | "mcp" | "stream" | "tool" | null;
	lastHeartbeatAt: number | null;
	mcpProgress: { progress: number; total?: number; message?: string } | null;
	lastTurnInputTokens: number | null;
};

export const INITIAL_LIVE_TURN_TELEMETRY: LiveTurnTelemetry = {
	phase: "idle",
	lastEventAt: 0,
	turnStartedAt: null,
	reasoningChars: 0,
	reasoningTokens: 0,
	outputChars: 0,
	outputTokens: 0,
	rollingTps: null,
	slowBurstMs: 0,
	burstTokens: 0,
	lastHeartbeatSource: null,
	lastHeartbeatAt: null,
	mcpProgress: null,
	lastTurnInputTokens: null,
};

/** Chunks that mean the model is answering again after a resend. */
const MODEL_OUTPUT_STREAMS = new Set([
	"chat_text",
	"chat_reasoning",
	"chat_media",
	"chat_tool_call_start",
	"chat_tool_call_update",
]);

/** Streams that are visible output; reasoning is not (Rogue build 19). */
const VISIBLE_OUTPUT_STREAMS = new Set([
	"chat_media",
	"chat_tool_call_start",
	"chat_tool_call_update",
]);

/** A status line for a tool call the model wrote as text (build 19). */
function makePlainTextToolCallMessage(sid: string | null): ChatMessage {
	return {
		id: makeId("model-guard"),
		sessionId: sid,
		role: "status",
		content: PLAIN_TEXT_TOOL_CALL_STATUS,
		createdAt: Date.now(),
		meta: { messageKind: "plain_text_tool_call" },
	};
}

const STOP_NOT_CONFIRMED_MESSAGE =
	"Stop not confirmed. Press Stop to try again.";
const COULD_NOT_STOP_MESSAGE = "Could not stop the task. Try again.";
/** Thrown inside startSession when New chat was pressed mid-start; never shown. */
const RESET_DURING_START_MESSAGE = "The chat was reset while the task was starting.";
const BUSY_STATUSES = new Set<ChatSessionStatus>([
	"starting",
	"running",
	"stopping",
]);

// Stale-stream fallback cadence for attached sessions (see the polling
// effect below): only poll after the live stream has been quiet this long,
// and re-check at this interval while it stays quiet.
const STALE_STREAM_QUIET_MS = 5_000;
const STALE_STREAM_POLL_INTERVAL_MS = 3_000;

type PendingToolOutput = {
	text: string;
	truncated: boolean;
	detachable?: boolean;
};

// ---------------------------------------------------------------------------
// Helpers (pure, no hooks)
// ---------------------------------------------------------------------------

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** A visible status line for a plugin the session could not fully use. */
function makePluginIssueMessage(
	sid: string | null,
	content: string,
): ChatMessage {
	return {
		id: makeId("plugin"),
		sessionId: sid,
		role: "status",
		content,
		createdAt: Date.now(),
		meta: { messageKind: "plugin_issue" },
	};
}

/** The notice text when a core log chunk reports a plugin issue. */
function readPluginIssueWarning(chunk: string): string | undefined {
	try {
		const parsed = JSON.parse(chunk) as {
			message?: unknown;
			metadata?: { pluginIssue?: unknown };
		};
		return parsed.metadata?.pluginIssue &&
			typeof parsed.message === "string" &&
			parsed.message.trim()
			? parsed.message.trim()
			: undefined;
	} catch {
		return undefined;
	}
}

function makeErrorChatMessage(
	sid: string | null,
	content: string,
	meta?: ChatMessage["meta"],
): ChatMessage {
	return {
		id: makeId("error"),
		sessionId: sid,
		role: "error",
		content: humanizeCloudSessionError(content),
		createdAt: Date.now(),
		...(meta ? { meta } : {}),
	};
}

function validateConfig(
	config: ChatSessionConfig,
	options?: { hasActiveSession?: boolean },
):
	| { parsed: ChatSessionConfig; error: null }
	| { parsed: null; error: string } {
	const runtimeConfig = normalizeRuntimeConfig(config);
	const result = ChatSessionConfigSchema.safeParse(runtimeConfig);
	if (!result.success) {
		return {
			parsed: null,
			error: result.error.issues.map((i) => i.message).join(", "),
		};
	}
	const credentialError = resolveCredentialError(result.data, options);
	if (credentialError) {
		return { parsed: null, error: credentialError };
	}
	return { parsed: result.data, error: null };
}

function sliceMessages(msgs: ChatMessage[]): ChatMessage[] {
	return msgs.length > MAX_MESSAGES ? msgs.slice(-MAX_MESSAGES) : msgs;
}

function sortMessagesChronologically(messages: ChatMessage[]): ChatMessage[] {
	return [...messages].sort((left, right) => {
		if (left.createdAt !== right.createdAt) {
			return left.createdAt - right.createdAt;
		}
		return left.id.localeCompare(right.id);
	});
}

// Live rows are stamped on this process's clock, not the sidecar's `ts`.
// Every timestamp a live row is compared against comes from here: the
// optimistic user bubble a send appends, `hydrationStartedAt`,
// `turnStartedAt`, and the preceding row in the thought-duration
// subtraction. The sidecar can run on another machine's clock (the
// browser-dev container, a remote hub), and mixing the two turned a
// finished reasoning row into a durationless "Thinking" whenever that clock
// trailed the browser by more than the time to first token. Persisted rows
// keep the runtime's timestamps and are consistent among themselves.
function chunkCreatedAt(): number {
	return Date.now();
}

function mergeHydratedMessagesWithLive(options: {
	hydrated: ChatMessage[];
	current: ChatMessage[];
	sessionId: string;
	hydrationStartedAt: number;
}): ChatMessage[] {
	const { hydrated, current, sessionId, hydrationStartedAt } = options;
	const liveDuringHydration = current.filter(
		(message) =>
			message.sessionId === sessionId &&
			message.createdAt >= hydrationStartedAt,
	);
	if (liveDuringHydration.length === 0) {
		return hydrated;
	}
	const hydratedKeyCounts = new Map<string, number>();
	for (const message of hydrated) {
		const key = `${message.role}\u0000${message.content}\u0000${message.reasoning ?? ""}`;
		hydratedKeyCounts.set(key, (hydratedKeyCounts.get(key) ?? 0) + 1);
	}
	const nonDuplicateLive = liveDuringHydration.filter((message) => {
		const key = `${message.role}\u0000${message.content}\u0000${message.reasoning ?? ""}`;
		const hydratedCount = hydratedKeyCounts.get(key) ?? 0;
		if (hydratedCount > 0) {
			if (hydratedCount === 1) {
				hydratedKeyCounts.delete(key);
			} else {
				hydratedKeyCounts.set(key, hydratedCount - 1);
			}
			return false;
		}
		return true;
	});
	return sortMessagesChronologically([...hydrated, ...nonDuplicateLive]);
}

type CloudOptimisticState = {
	sessionId: string;
	state: "pending" | "failed";
};

function comparableUserContent(content: string): string {
	return formatDisplayUserInput(content.trim());
}

function userMessageCounts(messages: ChatMessage[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const message of messages) {
		if (message.role !== "user") continue;
		const content = comparableUserContent(message.content);
		counts.set(content, (counts.get(content) ?? 0) + 1);
	}
	return counts;
}

export function mergeCloudSnapshotWithLive(
	hydrated: ChatMessage[],
	current: ChatMessage[],
	options: {
		sessionId: string;
		transcriptKnown: boolean;
		previousUserIds: Set<string>;
		optimisticStates: Map<string, CloudOptimisticState>;
		preserveUnmatchedLive?: boolean;
		preserveLiveMessageIds?: Set<string>;
	},
): ChatMessage[] {
	const reconciledHydrated = [...hydrated];
	const mergeImagesIntoHydrated = (
		index: number | undefined,
		source: ChatMessage,
	) => {
		if (index === undefined) return;
		const target = reconciledHydrated[index];
		if (!target) return;
		const existing = target.images ?? [];
		const additions = (source.images ?? []).filter(
			(image) =>
				!existing.some(
					(candidate) =>
						candidate.data === image.data &&
						candidate.mediaType === image.mediaType,
				),
		);
		const preserveId = options.preserveLiveMessageIds?.has(source.id) === true;
		if (additions.length > 0 || preserveId) {
			reconciledHydrated[index] = {
				...target,
				...(preserveId ? { id: source.id } : {}),
				images: [...existing, ...additions],
			};
		}
	};
	const messageKey = (message: ChatMessage) => {
		if (message.role === "tool" && message.meta?.toolCallId) {
			return `tool\u0000${message.meta.toolCallId}`;
		}
		const content =
			message.role === "user"
				? comparableUserContent(message.content)
				: message.content;
		return `${message.role}\u0000${content}\u0000${message.reasoning ?? ""}`;
	};
	const hydratedIndexesByKey = new Map<string, number[]>();
	for (const [index, message] of hydrated.entries()) {
		const key = messageKey(message);
		const indexes = hydratedIndexesByKey.get(key) ?? [];
		indexes.push(index);
		hydratedIndexesByKey.set(key, indexes);
	}
	const unmatchedHydratedAssistants = hydrated.flatMap((message, index) =>
		message.role === "assistant" && message.content
			? [{ index, text: message.content }]
			: [],
	);
	const liveOnly: ChatMessage[] = [];
	const optimistic: ChatMessage[] = [];
	for (const message of current) {
		if (message.sessionId && message.sessionId !== options.sessionId) {
			continue;
		}
		const optimisticState = options.optimisticStates.get(message.id);
		if (
			message.role === "user" &&
			optimisticState?.sessionId === options.sessionId
		) {
			optimistic.push(message);
			continue;
		}
		const key = messageKey(message);
		const matchingHydratedIndexes = hydratedIndexesByKey.get(key);
		if (matchingHydratedIndexes?.length) {
			const matchingIndex = matchingHydratedIndexes.shift();
			mergeImagesIntoHydrated(matchingIndex, message);
			if (matchingHydratedIndexes.length === 0) {
				hydratedIndexesByKey.delete(key);
			}
			if (message.role === "assistant" && message.content) {
				const index = unmatchedHydratedAssistants.findIndex(
					(candidate) => candidate.text === message.content,
				);
				if (index >= 0) unmatchedHydratedAssistants.splice(index, 1);
			}
			continue;
		}
		if (message.role === "assistant" && message.content) {
			const index = unmatchedHydratedAssistants.findIndex((candidate) =>
				candidate.text.includes(message.content),
			);
			if (index >= 0) {
				const [match] = unmatchedHydratedAssistants.splice(index, 1);
				mergeImagesIntoHydrated(match?.index, message);
				continue;
			}
		}
		// Canonical snapshots omit UI-only errors; retain those bubbles.
		if (options.preserveUnmatchedLive === false && message.role !== "error") {
			continue;
		}
		liveOnly.push(message);
	}

	// Canonical IDs survive the capped history window sliding forward.
	const reflectedUserIndexes = new Map<string, number[]>();
	for (const [index, message] of hydrated.entries()) {
		if (message.role !== "user" || options.previousUserIds.has(message.id)) {
			continue;
		}
		const content = comparableUserContent(message.content);
		const indexes = reflectedUserIndexes.get(content) ?? [];
		indexes.push(index);
		reflectedUserIndexes.set(content, indexes);
	}
	// Consume one newly reflected occurrence per pending prompt; retain failures.
	for (const message of optimistic) {
		const optimisticState = options.optimisticStates.get(message.id);
		const content = comparableUserContent(message.content);
		const reflectedIndexes = reflectedUserIndexes.get(content);
		if (
			options.transcriptKnown &&
			optimisticState?.state === "pending" &&
			reflectedIndexes?.length
		) {
			mergeImagesIntoHydrated(reflectedIndexes.shift(), message);
			options.optimisticStates.delete(message.id);
			continue;
		}
		liveOnly.push(message);
	}
	return sliceMessages(
		sortMessagesChronologically([...reconciledHydrated, ...liveOnly]),
	);
}

function deriveLiveToolState(messages: ChatMessage[]): {
	messageIds: Record<string, string>;
	inputs: Record<string, unknown>;
} {
	const messageIds: Record<string, string> = {};
	const inputs: Record<string, unknown> = {};
	for (const message of sortMessagesChronologically(messages)) {
		const toolCallId = message.meta?.toolCallId;
		if (!toolCallId) continue;
		const hookEventName = message.meta?.hookEventName;
		if (
			hookEventName === "tool_call_end" ||
			hookEventName === "history_tool_result"
		) {
			delete messageIds[toolCallId];
			delete inputs[toolCallId];
			continue;
		}
		if (
			hookEventName !== "tool_call_start" &&
			hookEventName !== "history_tool_use"
		) {
			continue;
		}
		messageIds[toolCallId] = message.id;
		try {
			const payload = JSON.parse(message.content) as unknown;
			if (
				payload &&
				typeof payload === "object" &&
				!Array.isArray(payload) &&
				Object.hasOwn(payload, "input")
			) {
				inputs[toolCallId] = (payload as { input?: unknown }).input;
			}
		} catch {
			// Routing only needs the ids. A malformed display payload must not
			// prevent later progress and completion events from reaching the card.
		}
	}
	return { messageIds, inputs };
}

function updateMessageById(
	messages: ChatMessage[],
	id: string,
	updater: (msg: ChatMessage) => ChatMessage,
): ChatMessage[] {
	let changed = false;
	const next = messages.map((msg) => {
		if (msg.id !== id) return msg;
		changed = true;
		return updater(msg);
	});
	return changed ? next : messages;
}

type SessionUsageSummary = {
	tokensIn: number;
	tokensOut: number;
	cacheReadTokens: number;
	totalCostUsd: number;
	/** Part of totalCostUsd priced from the catalog (no OpenRouter figure). */
	estimatedCostUsd: number;
};

type TurnCostTracker = {
	streamedCostUsd: number;
	streamedEstimatedUsd?: number;
	streamedReasoningTokens?: number;
	/** Upstream provider OpenRouter reported for this turn (last one wins). */
	servedBy?: string;
};

/**
 * Read current context usage and cumulative cost from persisted chat messages.
 *
 * Each assistant message contains metrics for one model request. The latest
 * request represents current context-window pressure; summing every request's
 * input would instead measure lifetime traffic and make the ring saturate even
 * after context compaction. Cost remains a session-wide sum.
 */
function summarizeSessionUsage(
	messages: ChatMessage[],
): SessionUsageSummary | undefined {
	let tokensIn: number | undefined;
	let tokensOut: number | undefined;
	let cacheReadTokens: number | undefined;
	let totalCostUsd = 0;
	let estimatedCostUsd = 0;
	let hasCost = false;

	for (const message of messages) {
		const meta = message.meta;
		if (!meta) continue;
		if (
			typeof meta.inputTokens === "number" ||
			typeof meta.outputTokens === "number" ||
			typeof meta.cacheReadTokens === "number"
		) {
			tokensIn = meta.inputTokens ?? 0;
			// Reasoning tokens are billed as output, so they count as output here.
			tokensOut = (meta.outputTokens ?? 0) + (meta.reasoningTokens ?? 0);
			cacheReadTokens = meta.cacheReadTokens ?? 0;
		}
		if (typeof meta.totalCost === "number") {
			totalCostUsd += meta.totalCost;
			hasCost = true;
		}
		if (typeof meta.estimatedCost === "number") {
			estimatedCostUsd += meta.estimatedCost;
		}
	}

	if (tokensIn === undefined && tokensOut === undefined && !hasCost) {
		return undefined;
	}
	return {
		tokensIn: tokensIn ?? 0,
		tokensOut: tokensOut ?? 0,
		cacheReadTokens: cacheReadTokens ?? 0,
		totalCostUsd,
		estimatedCostUsd,
	};
}

// ---------------------------------------------------------------------------
// Core log dispatcher — avoids repeated if/else chains
// ---------------------------------------------------------------------------

const LOG_DISPATCH: Record<string, typeof console.info> = {
	error: console.error,
	warn: console.warn,
	debug: console.debug,
};

// Core streams a steady flow of info/debug log chunks during a session.
// Serializing them through the console on the streaming hot path costs real
// CPU (DevTools keeps every entry alive), so anything below warn is dropped
// unless the user opts in via `localStorage.setItem("cline:debug-logs", "1")`.
let verboseCoreLogs: boolean | undefined;

function shouldLogVerboseCoreLogs(): boolean {
	if (verboseCoreLogs === undefined) {
		try {
			verboseCoreLogs = window.localStorage.getItem("cline:debug-logs") === "1";
		} catch {
			verboseCoreLogs = false;
		}
	}
	return verboseCoreLogs;
}

function dispatchCoreLog(chunk: string): void {
	let parsed: CoreLogChunk | undefined;
	try {
		parsed = JSON.parse(chunk) as CoreLogChunk;
	} catch {
		if (shouldLogVerboseCoreLogs()) console.info("[core]", chunk);
		return;
	}
	const level = parsed.level?.trim().toLowerCase() || "info";
	if (level !== "error" && level !== "warn" && !shouldLogVerboseCoreLogs()) {
		return;
	}
	const message = parsed.message?.trim() || chunk;
	(LOG_DISPATCH[level] ?? console.info)("[core]", message, parsed.metadata);
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useChatSession(environmentId: string) {
	const subscribeToEnvironment = useCallback(
		(name: string, listener: (payload: unknown) => void) =>
			desktopClient.subscribe(name, (payload) => {
				if (eventEnvironmentId(payload) === environmentId) listener(payload);
			}),
		[environmentId],
	);
	const [sessionId, setSessionId] = useState<string | null>(null);
	const [status, setStatus] = useState<ChatSessionStatus>("idle");
	const [isHydratingSession, setIsHydratingSession] = useState(false);
	const [isCloudSessionExpired, setIsCloudSessionExpired] = useState(false);
	const [config, setConfig] = useState<ChatSessionConfig>(() =>
		getInitialChatConfig(environmentId),
	);
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [rawTranscript, setRawTranscript] = useState("");
	const [error, setError] = useState<string | null>(null);
	// How the latest turn ended (e.g. "mistake_limit"); cleared when a new turn starts.
	const [lastFinishReason, setLastFinishReason] = useState<string | null>(null);
	// Runtime notices about the model layer (SDK retries, provider content
	// filter), for the routing engine. Bounded; ids only grow.
	const [providerSignals, setProviderSignals] = useState<ProviderSignal[]>([]);
	const providerSignalIdRef = useRef(0);
	const [toolCalls, setToolCalls] = useState(0);
	const [tokensIn, setTokensIn] = useState(0);
	const [telemetry, setTelemetry] = useState<LiveTurnTelemetry>(
		INITIAL_LIVE_TURN_TELEMETRY,
	);
	const telemetryRef = useRef<LiveTurnTelemetry>(INITIAL_LIVE_TURN_TELEMETRY);
	const burstRef = useRef<{
		mode: "thinking" | "streaming" | null;
		startedAt: number;
		chars: number;
		slowSince: number | null;
	}>({ mode: null, startedAt: 0, chars: 0, slowSince: null });
	const commitTelemetry = useCallback(() => {
		setTelemetry({ ...telemetryRef.current });
	}, []);
	const resetTelemetryForTurn = useCallback(
		(startedAt: number) => {
			burstRef.current = {
				mode: null,
				startedAt: 0,
				chars: 0,
				slowSince: null,
			};
			telemetryRef.current = {
				...INITIAL_LIVE_TURN_TELEMETRY,
				phase: "prefilling",
				turnStartedAt: startedAt,
				lastEventAt: startedAt,
				lastTurnInputTokens: telemetryRef.current.lastTurnInputTokens,
			};
			setTelemetry({ ...telemetryRef.current });
		},
		[],
	);
	const [tokensOut, setTokensOut] = useState(0);
	const [cacheReadTokens, setCacheReadTokens] = useState(0);
	const [totalCostUsd, setTotalCostUsd] = useState(0);
	const [estimatedCostUsd, setEstimatedCostUsd] = useState(0);
	const [fileDiffs, setFileDiffs] = useState<SessionFileDiff[]>([]);
	const [diffSummary, setDiffSummary] =
		useState<SessionDiffSummary>(EMPTY_DIFF_SUMMARY);
	// Rogue Agent build 24: true when the diff counts above were recounted from
	// the real files, so the header can trust them over the edit journal (which
	// still lists edits a checkpoint restore took back).
	const [diffFromWorkspace, setDiffFromWorkspace] = useState(false);
	const [activeAssistantMessageId, setActiveAssistantMessageId] = useState<
		string | null
	>(null);
	// Names what the runtime is doing before the first output of a turn (in
	// place of "Thinking..."); ephemeral, cleared when the turn moves on.
	const [activityLabel, setActivityLabel] = useState<string | null>(null);
	// The retry wait label currently shown as the activity label, if any, so
	// model output clears it without wiping a different label.
	const providerRetryLabelRef = useRef<string | null>(null);
	// Tool auto-approval each session started with in this window.
	const sessionAutoApproveRef = useRef<Record<string, boolean>>({});
	// The pending wait with its receive time, so the run strip can count the
	// seconds down itself; shown only while its label is the activity label.
	const [providerRetryCountdown, setProviderRetryCountdown] =
		useState<ProviderRetryCountdown | null>(null);
	const clearProviderRetryLabel = useCallback(() => {
		const label = providerRetryLabelRef.current;
		if (label === null) return;
		providerRetryLabelRef.current = null;
		setProviderRetryCountdown(null);
		setActivityLabel((current) => (current === label ? null : current));
	}, []);
	// Rogue build 19: a model request thinking past the threshold with no
	// output. Shown only while its label is the activity label.
	const reasoningRunawayLabelRef = useRef<string | null>(null);
	const [reasoningRunaway, setReasoningRunaway] =
		useState<ReasoningRunawayLive | null>(null);
	const clearReasoningRunawayLabel = useCallback(() => {
		const label = reasoningRunawayLabelRef.current;
		if (label === null) return;
		reasoningRunawayLabelRef.current = null;
		setReasoningRunaway(null);
		setActivityLabel((current) => (current === label ? null : current));
	}, []);
	const [hydratedHistorySessionId, setHydratedHistorySessionId] = useState<
		string | null
	>(null);
	const [pendingToolApprovals, setPendingToolApprovals] = useState<
		ToolApprovalRequestItem[]
	>([]);
	const [pendingAskQuestions, setPendingAskQuestions] = useState<
		AskQuestionRequestItem[]
	>([]);
	const [promptsInQueue, setPromptsInQueueState] = useState<PromptInQueue[]>(
		[],
	);
	const queueRevisionRef = useRef(0);
	const setPromptsInQueue = useCallback(
		(value: React.SetStateAction<PromptInQueue[]>) => {
			// Invalidate in-flight snapshots immediately, before React renders.
			queueRevisionRef.current += 1;
			setPromptsInQueueState(value);
		},
		[],
	);
	const messagesRef = useRef<ChatMessage[]>([]);
	// When the last chat_event chunk for the active session arrived. The
	// stale-stream fallback below only polls while this stays quiet.
	const lastLiveChunkAtRef = useRef(0);
	const promptsInQueueRef = useRef<PromptInQueue[]>([]);
	const liveToolMessageIdsRef = useRef<Record<string, string>>({});
	const pendingToolOutputRef = useRef(new Map<string, PendingToolOutput>());
	// Optimistic user bubbles whose prompt is still in flight, by message id.
	// A chat_queued_prompt_start event may only re-key one of these — never a
	// same-content message left over from an earlier turn (see the handler).
	const outstandingOptimisticUserIdsRef = useRef<Set<string>>(new Set());
	const cloudOptimisticStatesRef = useRef<Map<string, CloudOptimisticState>>(
		new Map(),
	);
	const cloudTranscriptKnownRef = useRef<Record<string, boolean>>({});
	const cloudTranscriptUserIdsRef = useRef<Record<string, Set<string>>>({});
	// Which optimistic bubble each queued user-message id re-keyed. The re-key
	// updater consumes the outstanding set on its first run, so StrictMode's
	// double-invoked updater needs this memo to reach the same result on its
	// re-run instead of appending a duplicate bubble.
	const rekeyedOptimisticIdByMessageIdRef = useRef<Record<string, string>>({});
	const liveToolInputsRef = useRef<Record<string, unknown>>({});
	const activeSessionIdRef = useRef<string | null>(null);
	const providerIdRef = useRef(config.provider);
	const providerAuthRef = useRef(config.providerAuth);
	const activeAssistantMessageIdRef = useRef<string | null>(null);
	const lastStreamIndexBySessionRef = useRef<Record<string, number>>({});
	const lastStreamBootBySessionRef = useRef<Record<string, string>>({});
	const abortedRef = useRef(false);
	// Wave 10: every Stop bumps this at once. A send that began before the Stop
	// sees a different number after each wait and stands down.
	const cancelGenerationRef = useRef(0);
	/** Bumped by reset: a send that began before it no longer owns the chat (wave 13, item 22). */
	const resetGenerationRef = useRef(0);
	const abortFallbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	const hydrationRequestIdRef = useRef(0);
	/** Bumped by each live approval/question event; a re-read that began earlier is stale. */
	const pendingRevisionRef = useRef(0);
	const workspaceSelectionRequestRef = useRef(0);
	const sessionStartPromiseRef = useRef<Promise<string> | null>(null);
	const promptDispatchTailRef = useRef<Promise<void>>(Promise.resolve());
	const pendingQueueSubmissionsRef = useRef(new Map<Promise<void>, string>());
	const activePromptSubmissionsRef = useRef(0);
	const pendingDirectSendSessionIdsRef = useRef<Set<string>>(new Set());
	const activeTurnCostTrackerRef = useRef<TurnCostTracker | null>(null);
	const unpersistedCostUsdRef = useRef(0);
	const lastPersistedCostUsdRef = useRef(0);
	const unpersistedEstimatedUsdRef = useRef(0);
	const lastPersistedEstimatedUsdRef = useRef(0);
	// Bumped whenever a new turn begins; lets async queue checks detect that
	// their result is stale because another turn already started.
	const turnEpochRef = useRef(0);
	// Epoch at which the current turn reached a terminal status. Hub-projected
	// chat_session_status events are asynchronous and a stale "running" can
	// trail chat_done; when no new turn has started since the turn settled
	// (epoch unchanged), such a "running" must not reopen the turn.
	const turnSettledEpochRef = useRef(-1);
	// Runtime status changes supersede local status captured by an abort.
	const authoritativeStatusRevisionRef = useRef(0);
	// Snapshot used to keep a late send response from overwriting a newer status.
	const abortStatusRevisionRef = useRef(0);
	// Last error-level core log per session, used to explain failed turns.
	const lastCoreErrorBySessionRef = useRef<Record<string, string>>({});
	// Identifies the logical turn that owns a failure. Queue submission bumps
	// the broader turn epoch, but this advances only when that queued turn starts.
	const failureTurnGenerationRef = useRef(0);
	// The failure bubble already shown for the current turn, so a second
	// report of the same failure updates it instead of adding another.
	const shownTurnFailureRef = useRef<{
		sid: string;
		generation: number;
		id: string;
		hasDetail: boolean;
	} | null>(null);
	// Wave 14, item 8: a send whose connection dropped before the helper
	// answered. The run may still be going, so this is "outcome unknown", not
	// "failed", until the helper is asked (see the reconcile effect).
	const [outcomeUnknown, setOutcomeUnknown] = useState(false);
	// Wave 15, item 1: sends whose outcome is unknown. Each waits for the
	// helper's transcript to show the prompt before its saved copy is dropped.
	const unknownSendProofsRef = useRef<
		Array<{
			sessionId: string;
			text: string;
			/** User messages already in the chat when the send started (wave 18). */
			userMessagesBefore: number;
			fn: () => void;
		}>
	>([]);
	const outcomeUnknownRef = useRef<{
		sessionId: string;
		epoch: number;
		resetGeneration: number;
	} | null>(null);
	const [chatTransportState, setChatTransportState] =
		useState<ChatTransportState>(desktopClient.getTransportState());
	const [chatTransportError, setChatTransportError] = useState<string | null>(
		desktopClient.getTransportError(),
	);
	// Wave 15 (B4): the cost is a running total kept apart from the 800-message
	// window, so it never goes down when old messages drop out of it.
	const sessionCostTotalRef = useRef(createSessionCostTotal());
	const persistedUsage = useMemo(() => {
		if (!sessionId) return undefined;
		const summary = summarizeSessionUsage(
			messages.filter((message) => message.sessionId === sessionId),
		);
		const running = sessionCostTotalRef.current.observe(sessionId, messages);
		if (!summary) return undefined;
		if (!running) return summary;
		return {
			...summary,
			totalCostUsd: Math.max(summary.totalCostUsd, running.totalCostUsd),
			estimatedCostUsd: Math.max(
				summary.estimatedCostUsd,
				running.estimatedCostUsd,
			),
		};
	}, [messages, sessionId]);
	const persistedTokensIn = persistedUsage?.tokensIn;
	const persistedTokensOut = persistedUsage?.tokensOut;
	const persistedCacheReadTokens = persistedUsage?.cacheReadTokens;
	const persistedTotalCostUsd = persistedUsage?.totalCostUsd;
	const persistedEstimatedCostUsd = persistedUsage?.estimatedCostUsd;
	// ---- Ref syncs ----

	useEffect(() => {
		activeSessionIdRef.current = sessionId;
	}, [sessionId]);
	useEffect(() => {
		activeAssistantMessageIdRef.current = activeAssistantMessageId;
	}, [activeAssistantMessageId]);
	useEffect(() => {
		messagesRef.current = messages;
	}, [messages]);
	useEffect(() => {
		providerIdRef.current = config.provider;
		providerAuthRef.current = config.providerAuth;
	}, [config.provider, config.providerAuth]);
	useEffect(() => {
		if (
			persistedTokensIn === undefined ||
			persistedTokensOut === undefined ||
			persistedTotalCostUsd === undefined
		) {
			return;
		}
		setTokensIn(persistedTokensIn);
		setTokensOut(persistedTokensOut);
		setCacheReadTokens(persistedCacheReadTokens ?? 0);
		// Move newly persisted spend out of the live ledger. Multiple queued turns
		// may finish before their message metadata is hydrated, so this ledger is
		// session-wide rather than tied only to the currently active turn.
		const newlyPersistedCostUsd = Math.max(
			0,
			persistedTotalCostUsd - lastPersistedCostUsdRef.current,
		);
		unpersistedCostUsdRef.current = Math.max(
			0,
			unpersistedCostUsdRef.current - newlyPersistedCostUsd,
		);
		lastPersistedCostUsdRef.current = persistedTotalCostUsd;
		setTotalCostUsd(persistedTotalCostUsd + unpersistedCostUsdRef.current);
		const persistedEstimated = persistedEstimatedCostUsd ?? 0;
		const newlyPersistedEstimated = Math.max(
			0,
			persistedEstimated - lastPersistedEstimatedUsdRef.current,
		);
		unpersistedEstimatedUsdRef.current = Math.max(
			0,
			unpersistedEstimatedUsdRef.current - newlyPersistedEstimated,
		);
		lastPersistedEstimatedUsdRef.current = persistedEstimated;
		setEstimatedCostUsd(
			persistedEstimated + unpersistedEstimatedUsdRef.current,
		);
	}, [
		persistedTokensIn,
		persistedTokensOut,
		persistedCacheReadTokens,
		persistedTotalCostUsd,
		persistedEstimatedCostUsd,
	]);
	useEffect(() => {
		promptsInQueueRef.current = promptsInQueue;
	}, [promptsInQueue]);

	const setWorkspacePath = useCallback((workspacePath: string): void => {
		workspaceSelectionRequestRef.current += 1;
		const normalized = workspacePath.trim();
		setConfig((previous) => ({
			...previous,
			workspaceRoot: normalized,
			cwd: normalized,
		}));
	}, []);

	// ---- Shared state reset helpers ----

	const clearLiveToolRefs = useCallback(() => {
		liveToolMessageIdsRef.current = {};
		liveToolInputsRef.current = {};
		pendingToolOutputRef.current = new Map();
	}, []);

	const applyCloudSnapshotMessages = useCallback(
		(options: {
			sessionId: string;
			messages: ChatMessage[];
			preserveUnmatchedLive?: boolean;
			transcriptKnown?: boolean;
			preserveLiveRouting?: boolean;
		}) => {
			const previousUserIds =
				cloudTranscriptUserIdsRef.current[options.sessionId] ?? new Set();
			const transcriptKnown =
				cloudTranscriptKnownRef.current[options.sessionId] === true;
			const preservedMessageIds = options.preserveLiveRouting
				? new Set([
						...(activeAssistantMessageIdRef.current
							? [activeAssistantMessageIdRef.current]
							: []),
						...Object.values(liveToolMessageIdsRef.current),
					])
				: undefined;
			// React may replay the updater; each pass needs the same optimistic ownership.
			const optimisticStates = new Map(cloudOptimisticStatesRef.current);
			setMessages((current) => {
				const unmatchedOptimisticStates = new Map(optimisticStates);
				const merged = mergeCloudSnapshotWithLive(options.messages, current, {
					sessionId: options.sessionId,
					transcriptKnown,
					previousUserIds,
					optimisticStates: unmatchedOptimisticStates,
					preserveUnmatchedLive: options.preserveUnmatchedLive,
					preserveLiveMessageIds: preservedMessageIds,
				});
				for (const [id, state] of optimisticStates) {
					if (
						!unmatchedOptimisticStates.has(id) &&
						cloudOptimisticStatesRef.current.get(id) === state
					) {
						cloudOptimisticStatesRef.current.delete(id);
					}
				}
				if (options.preserveLiveRouting) {
					const liveToolState = deriveLiveToolState(merged);
					liveToolMessageIdsRef.current = liveToolState.messageIds;
					liveToolInputsRef.current = liveToolState.inputs;
				}
				return merged;
			});
			cloudTranscriptUserIdsRef.current[options.sessionId] = new Set(
				options.messages
					.filter((message) => message.role === "user")
					.map((message) => message.id),
			);
			cloudTranscriptKnownRef.current[options.sessionId] =
				options.transcriptKnown !== false;
		},
		[],
	);

	const resetStreamDedupe = useCallback((targetSessionId?: string | null) => {
		if (targetSessionId) {
			delete lastStreamIndexBySessionRef.current[targetSessionId];
			delete lastStreamBootBySessionRef.current[targetSessionId];
			return;
		}
		lastStreamIndexBySessionRef.current = {};
		lastStreamBootBySessionRef.current = {};
	}, []);

	const clearAbortFallbackTimeout = useCallback(() => {
		if (abortFallbackTimeoutRef.current) {
			clearTimeout(abortFallbackTimeoutRef.current);
			abortFallbackTimeoutRef.current = null;
		}
	}, []);

	const resetCounters = useCallback(() => {
		activeTurnCostTrackerRef.current = null;
		unpersistedCostUsdRef.current = 0;
		lastPersistedCostUsdRef.current = 0;
		unpersistedEstimatedUsdRef.current = 0;
		lastPersistedEstimatedUsdRef.current = 0;
		setToolCalls(0);
		setTokensIn(0);
		setTokensOut(0);
		setCacheReadTokens(0);
		setTotalCostUsd(0);
		setEstimatedCostUsd(0);
		setFileDiffs([]);
		setDiffSummary(EMPTY_DIFF_SUMMARY);
		burstRef.current = {
			mode: null,
			startedAt: 0,
			chars: 0,
			slowSince: null,
		};
		telemetryRef.current = INITIAL_LIVE_TURN_TELEMETRY;
		setTelemetry(INITIAL_LIVE_TURN_TELEMETRY);
	}, []);

	const setErrorState = useCallback(
		(msg: string, sid: string | null = null, meta?: ChatMessage["meta"]) => {
			outstandingOptimisticUserIdsRef.current.clear();
			rekeyedOptimisticIdByMessageIdRef.current = {};
			burstRef.current = {
				mode: null,
				startedAt: 0,
				chars: 0,
				slowSince: null,
			};
			telemetryRef.current = {
				...telemetryRef.current,
				phase: "idle",
				mcpProgress: null,
				rollingTps: null,
				slowBurstMs: 0,
				burstTokens: 0,
			};
			setTelemetry({ ...telemetryRef.current });
			setError(msg);
			setStatus("error");
			setMessages((prev) =>
				sliceMessages([...prev, makeErrorChatMessage(sid, msg, meta)]),
			);
		},
		[],
	);

	// A session that fails to start over credentials (a fresh session hits the
	// rejected OAuth refresh in start, not in the turn) gets the same guidance
	// and fix action as a failed turn instead of the raw runtime message.
	const reportSessionStartFailure = useCallback(
		(err: unknown, sid: string | null) => {
			const message = errorMessage(err);
			const providerId = providerIdRef.current;
			if (!isCredentialFailure(message)) {
				setErrorState(message, sid);
				return;
			}
			setErrorState(
				`${message} ${resolveCredentialFailureHint(providerId, providerAuthRef.current)}`,
				sid,
				credentialFailureMeta(providerId, providerAuthRef.current),
			);
		},
		[setErrorState],
	);

	// Surfaces a failed turn in the transcript. Some turns (for example the
	// first prompt of a fresh session, which the runtime consumes from its
	// queue) never resolve through the send() RPC, so without this the app
	// fails silently: the user message sits alone with no response and no
	// explanation. The RPC path and the chat_done stream can both report the
	// same failure, and chat_done often lands first with no detail (the hub's
	// run.failed for a thrown send carries none); the later, detailed report
	// then upgrades the bubble in place rather than adding a second one. The
	// `error` state follows the bubble so the chat never also shows it as a
	// banner.
	const appendTurnFailureMessage = useCallback(
		(
			sid: string,
			detail: string,
			ownedGeneration?: number,
			ownedProviderId?: string,
			ownedProviderAuth?: ProviderAuthInfo,
		) => {
			const generation = ownedGeneration ?? failureTurnGenerationRef.current;
			const isCurrentTurn =
				sid === activeSessionIdRef.current &&
				generation === failureTurnGenerationRef.current;
			const description =
				detail.trim() ||
				(isCurrentTurn
					? lastCoreErrorBySessionRef.current[sid]?.trim() || ""
					: "");
			const looksCredentialRelated =
				!description || isCredentialFailure(description);
			const providerId = ownedProviderId ?? providerIdRef.current;
			// Use the auth facts captured with the submitted provider; the current
			// selection may have changed since the turn started.
			const providerAuth =
				ownedProviderId === undefined
					? providerAuthRef.current
					: ownedProviderAuth;
			const content = formatRunError(description, providerId, providerAuth);
			const meta = {
				providerId,
				...(looksCredentialRelated
					? credentialFailureMeta(providerId, providerAuth)
					: {}),
			};
			const shown = shownTurnFailureRef.current;
			if (shown && shown.sid === sid && shown.generation === generation) {
				if (!description || shown.hasDetail) {
					return;
				}
				shown.hasDetail = true;
				setMessages((prev) =>
					updateMessageById(prev, shown.id, (message) => ({
						...message,
						content,
						meta,
					})),
				);
				if (isCurrentTurn) setError(content);
				return;
			}
			if (!isCurrentTurn) return;
			const message = makeErrorChatMessage(sid, content, meta);
			shownTurnFailureRef.current = {
				sid,
				generation,
				id: message.id,
				hasDetail: Boolean(description),
			};
			setMessages((prev) => sliceMessages([...prev, message]));
			setError(content);
		},
		[],
	);

	// Keep a live failure while persistence catches up. Once canonical history
	// contains the failed turn's error, it replaces the temporary UI bubble.
	const applyCanonicalHistory = useCallback(
		(sid: string, historyMessages: ChatMessage[]) => {
			setMessages((prev) => {
				const sessionMessages = prev.filter(
					(message) => message.sessionId === sid,
				);
				// Keep the entire live turn, including partial assistant/tool output,
				// until canonical history contains this run's terminal error.
				if (!canReplaceFailedTurn(sessionMessages, historyMessages))
					return prev;
				return keepLiveGuardNotices(sessionMessages, historyMessages);
			});
		},
		[],
	);

	// Finalizes a turn that settled through the event stream rather than a
	// blocking send() RPC. Queued turns (including the first prompt of a fresh
	// session, which the runtime routes through its queue) resolve their send()
	// RPC early with { queued: true }, so nothing else clears the streaming
	// shimmer or reconciles the live-streamed content against the persisted
	// transcript — without this, a turn whose deltas were incomplete stays
	// visually "streaming" forever and only heals when a later non-queued send
	// happens to rehydrate history.
	const turnEndReconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	const finalizeSettledTurn = useCallback(
		(sid: string) => {
			if (activePromptSubmissionsRef.current > 0) {
				// A blocking send() RPC is still in flight for this turn: its
				// completion path applies the result text, rehydrates canonical
				// history, and clears the streaming id itself. Clearing the id
				// here would make that path mint a duplicate assistant bubble.
				return;
			}
			activeAssistantMessageIdRef.current = null;
			setActiveAssistantMessageId(null);
			const epoch = turnEpochRef.current;
			if (turnEndReconcileTimerRef.current !== null) {
				clearTimeout(turnEndReconcileTimerRef.current);
			}
			turnEndReconcileTimerRef.current = setTimeout(() => {
				turnEndReconcileTimerRef.current = null;
				void desktopClient
					.invoke<ChatMessage[]>("read_session_messages", {
						environmentId,
						sessionId: sid,
						maxMessages: MAX_MESSAGES,
					})
					.then((historyMessages) => {
						if (
							activeSessionIdRef.current !== sid ||
							turnEpochRef.current !== epoch ||
							activePromptSubmissionsRef.current > 0
						) {
							// A new turn started while the read was in flight; its
							// own lifecycle owns the transcript from here on.
							return;
						}
						if (
							historyMessages.length === 0 ||
							!historyMessages.some(
								(message) =>
									message.role === "assistant" || message.role === "error",
							)
						) {
							// Persistence has not caught up: keep the live state
							// rather than wiping it with an incomplete transcript.
							return;
						}
						applyCanonicalHistory(sid, historyMessages);
					})
					.catch(() => {
						// Keep optimistic state if the hydration read fails.
					});
			}, TURN_END_RECONCILE_DELAY_MS);
		},
		[applyCanonicalHistory, environmentId],
	);

	useEffect(() => {
		return () => {
			if (turnEndReconcileTimerRef.current !== null) {
				clearTimeout(turnEndReconcileTimerRef.current);
			}
		};
	}, []);

	// ---- Data fetching ----

	const postSession = useCallback(
		async (body: Record<string, unknown>) => {
			const bodyConfig =
				body.config &&
				typeof body.config === "object" &&
				!Array.isArray(body.config)
					? (body.config as Record<string, unknown>)
					: {};
			// A session keeps the tool-approval choice it started with, even when
			// a send carries a config snapshot taken before the start.
			const startedAutoApprove =
				body.action === "send" && typeof body.sessionId === "string"
					? sessionAutoApproveRef.current[body.sessionId]
					: undefined;
			const request = {
				request: {
					...body,
					config: {
						...bodyConfig,
						environmentId,
						...(body.config && typeof startedAutoApprove === "boolean"
							? { autoApproveTools: startedAutoApprove }
							: {}),
					},
				},
			};
			if (
				body.action === "send" ||
				(body.action === "start" && bodyConfig.executionTarget === "cloud")
			) {
				return await desktopClient.invoke<ChatSessionCommandResponse>(
					"chat_session_command",
					request,
					{ timeoutMs: null },
				);
			}
			return await desktopClient.invoke<ChatSessionCommandResponse>(
				"chat_session_command",
				request,
			);
		},
		[environmentId],
	);

	// Confirms a "still running because prompts are queued" status against the
	// server. The local queue snapshot can be stale when the dequeue
	// notification races the turn-completion event, which would otherwise
	// leave the composer stuck on "Agent is working..." forever.
	const verifyQueueStillBusy = useCallback(
		(sid: string) => {
			const epoch = turnEpochRef.current;
			const queueRevision = queueRevisionRef.current;
			void postSession({ action: "pending_prompts", sessionId: sid })
				.then((payload) => {
					if (
						activeSessionIdRef.current !== sid ||
						turnEpochRef.current !== epoch ||
						queueRevisionRef.current !== queueRevision
					) {
						return;
					}
					const items = Array.isArray(payload.promptsInQueue)
						? payload.promptsInQueue
						: [];
					setPromptsInQueue(items);
					if (items.length === 0) {
						turnSettledEpochRef.current = turnEpochRef.current;
						authoritativeStatusRevisionRef.current += 1;
						setStatus((current) =>
							current === "running" || current === "stopping"
								? "completed"
								: current,
						);
						finalizeSettledTurn(sid);
					}
				})
				.catch(() => {
					// Keep the last known state on transient transport failures.
				});
		},
		[finalizeSettledTurn, postSession, setPromptsInQueue],
	);

	const refreshPromptsInQueue = useCallback(
		async (targetSessionId: string | null) => {
			if (!targetSessionId) {
				setPromptsInQueue([]);
				return;
			}
			try {
				const epoch = turnEpochRef.current;
				const queueRevision = queueRevisionRef.current;
				const payload = await postSession({
					action: "pending_prompts",
					sessionId: targetSessionId,
				});
				// Wave 14, item 18: an older answer never replaces a newer
				// queue, another session's queue, or the queue of a newer turn.
				if (
					activeSessionIdRef.current !== targetSessionId ||
					turnEpochRef.current !== epoch ||
					queueRevisionRef.current !== queueRevision
				) {
					return;
				}
				setPromptsInQueue(
					Array.isArray(payload.promptsInQueue) ? payload.promptsInQueue : [],
				);
			} catch {
				// Ignore queue refresh failures and keep the last known state.
			}
		},
		[postSession, setPromptsInQueue],
	);

	const applyPromptsInQueue = useCallback(
		(value: unknown) => {
			if (!Array.isArray(value)) {
				return;
			}
			setPromptsInQueue(value as PromptInQueue[]);
		},
		[setPromptsInQueue],
	);

	const sessionDiffCwd = (config.cwd || config.workspaceRoot || "").trim();
	// Latest values for the restore-time recount, kept in refs so the refresh
	// callback (an effect dependency) does not change on every config edit.
	const postSessionRef = useRef(postSession);
	postSessionRef.current = postSession;
	const configRef = useRef(config);
	configRef.current = config;
	// Rogue Agent build 24: several refreshes can be in flight at once (a
	// restore and the session-change effect both ask). Only the newest one may
	// set the header, so a slower, older reply cannot overwrite a newer count.
	const diffRefreshSeqRef = useRef(0);
	const refreshSessionDiffSummary = useCallback(
		async (targetSessionId: string, _options?: { fromWorkspace?: boolean }) => {
			const seq = ++diffRefreshSeqRef.current;
			try {
				const events = await desktopClient.invoke<ChatSessionHookEvent[]>(
					"read_session_hooks",
					{ environmentId, sessionId: targetSessionId, limit: MAX_MESSAGES },
				);
				let diffState = buildSessionDiffState(events, sessionDiffCwd);
				if (diffState.fileDiffs.length === 0) {
					// Rogue Agent build 24: the hook log can be empty for a session
					// (measured live: read_session_hooks returned [] after two edit
					// turns), so the restore recount never ran. Fall back to the
					// edits the chat itself shows, the same list the header used.
					diffState = buildSessionDiffState(
						diffEventsFromMessages(messagesRef.current, targetSessionId),
						sessionDiffCwd,
					);
				}
				let fileDiffsNow = diffState.fileDiffs;
				let summaryNow = diffState.summary;
				let fromWorkspace = false;
				if (fileDiffsNow.length > 0) {
					// Rogue Agent build 24: the hook log and the edit journal still
					// list edits a restore took back, so the counts always come from
					// the real files (what differs from the session's first
					// checkpoint) when that check works. Measured live in Build 23 and
					// in the first Build 24 install: the header kept +4 after restores
					// because it read the edit journal, not these counts.
					try {
						const compared = (await postSessionRef.current({
							action: "compare_checkpoint",
							sessionId: targetSessionId,
							checkpointRunCount: 1,
							config: configRef.current,
						})) as CheckpointCompare;
						const reconciled = reconcileDiffsWithWorkspace(
							fileDiffsNow,
							compared,
						);
						fileDiffsNow = reconciled.fileDiffs;
						summaryNow = reconciled.summary;
						fromWorkspace = true;
					} catch {
						// No checkpoint or not a git folder: keep the log's numbers.
					}
				}
				if (seq !== diffRefreshSeqRef.current) return;
				setFileDiffs(fileDiffsNow);
				setDiffSummary(summaryNow);
				setDiffFromWorkspace(fromWorkspace);
				setToolCalls(
					events.filter(
						(e) =>
							e.hookEventName === "tool_call" || e.hookName === "tool_call",
					).length,
				);
			} catch {
				// Ignore in non-Tauri mode.
			}
		},
		[environmentId, sessionDiffCwd],
	);

	// Re-reads the active session's counts, e.g. after a single edit is undone
	// from the changes panel (Rogue Agent build 24).
	const refreshActiveDiffs = useCallback(() => {
		const id = activeSessionIdRef.current;
		if (id) void refreshSessionDiffSummary(id);
	}, [refreshSessionDiffSummary]);

	// ---- Message helpers ----

	const addMessage = useCallback((message: ChatMessage) => {
		setMessages((prev) => sliceMessages([...prev, message]));
	}, []);

	const shouldApplyStreamChunk = useCallback((payload: AgentChunkEvent) => {
		const index = payload.index;
		if (typeof index !== "number") {
			return true;
		}
		// `index` counts up inside one sidecar process. When the sidecar is
		// replaced under a live webview the counter restarts at 1, and without
		// this the high-water mark below would silently discard the whole
		// stream — user messages and tool rows included — until the new
		// process counted past the old run.
		const boot = payload.boot;
		if (boot !== undefined) {
			const previousBoot =
				lastStreamBootBySessionRef.current[payload.sessionId];
			if (previousBoot !== boot) {
				lastStreamBootBySessionRef.current[payload.sessionId] = boot;
				lastStreamIndexBySessionRef.current[payload.sessionId] = index;
				return true;
			}
		}
		const previous = lastStreamIndexBySessionRef.current[payload.sessionId];
		if (previous !== undefined && index <= previous) {
			return false;
		}
		lastStreamIndexBySessionRef.current[payload.sessionId] = index;
		return true;
	}, []);

	const materializeToolMessagesFromResult = useCallback(
		(options: {
			sessionId: string;
			turnStartedAt: number;
			toolCalls: NonNullable<ChatApiResult["toolCalls"]>;
		}) => {
			const { sessionId: targetSessionId, turnStartedAt, toolCalls } = options;
			if (toolCalls.length === 0) return;
			setMessages((prev) => {
				const hasLive = prev.some(
					(m) =>
						m.sessionId === targetSessionId &&
						m.role === "tool" &&
						m.createdAt >= turnStartedAt,
				);
				if (hasLive) return prev;

				const next = [...prev];
				for (const call of toolCalls) {
					next.push({
						id: makeId("tool"),
						sessionId: targetSessionId,
						role: "tool",
						content: buildToolPayloadString({
							toolName: call.name,
							input: call.input,
							output: call.output,
							error: call.error,
						}),
						createdAt: turnStartedAt + next.length,
						meta: { toolName: call.name, hookEventName: "tool_call_end" },
					});
				}
				return sliceMessages(sortMessagesChronologically(next));
			});
		},
		[],
	);

	const appendMessageContent = useCallback((id: string, chunk: string) => {
		if (!chunk) return;
		setMessages((prev) =>
			updateMessageById(prev, id, (msg) => {
				const existing = msg.content;
				if (existing.endsWith(chunk)) return msg;
				const content = chunk.startsWith(existing)
					? chunk
					: `${existing}${chunk}`;
				return { ...msg, content };
			}),
		);
	}, []);

	const appendMessageReasoning = useCallback(
		(id: string, chunk: string, redacted = false) => {
			if (!chunk && !redacted) return;
			setMessages((prev) =>
				updateMessageById(prev, id, (msg) => {
					const reasoningChunk = chunk || (redacted ? "[redacted]" : "");
					const existing = msg.reasoning ?? "";
					if (reasoningChunk && existing.endsWith(reasoningChunk)) {
						return redacted && !msg.reasoningRedacted
							? { ...msg, reasoningRedacted: true }
							: msg;
					}
					return {
						...msg,
						reasoning: `${existing}${reasoningChunk}`,
						reasoningRedacted: msg.reasoningRedacted || redacted,
					};
				}),
			);
		},
		[],
	);

	// ---- Stream coalescing ----
	//
	// Text/reasoning deltas and command chunks can arrive rapidly, and a React commit
	// re-renders the whole conversation for every word. Deltas are buffered in
	// refs and flushed on a short timer, so streaming costs at most ~20 commits
	// per second regardless of token rate while still feeling live.

	const pendingStreamTextRef = useRef(new Map<string, string>());
	const pendingStreamReasoningRef = useRef(
		new Map<string, { text: string; redacted: boolean }>(),
	);
	const pendingStreamTranscriptRef = useRef("");
	const streamFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);

	const flushPendingStream = useCallback(() => {
		if (streamFlushTimerRef.current !== null) {
			clearTimeout(streamFlushTimerRef.current);
			streamFlushTimerRef.current = null;
		}
		const texts = pendingStreamTextRef.current;
		if (texts.size > 0) {
			pendingStreamTextRef.current = new Map();
			for (const [id, chunk] of texts) {
				appendMessageContent(id, chunk);
			}
		}
		const reasonings = pendingStreamReasoningRef.current;
		if (reasonings.size > 0) {
			pendingStreamReasoningRef.current = new Map();
			for (const [id, entry] of reasonings) {
				appendMessageReasoning(id, entry.text, entry.redacted);
			}
		}
		const toolOutputs = pendingToolOutputRef.current;
		if (toolOutputs.size > 0) {
			pendingToolOutputRef.current = new Map();
			setMessages((prev) =>
				prev.map((message) => {
					const pending = toolOutputs.get(message.id);
					if (!pending) return message;
					const merged = appendCappedCommandOutput(
						message.meta?.toolOutput ?? "",
						pending.text,
					);
					const toolOutputTruncated = Boolean(
						message.meta?.toolOutputTruncated ||
							pending.truncated ||
							merged.truncated,
					);
					const toolDetachable =
						pending.detachable ?? message.meta?.toolDetachable;
					if (
						merged.output === (message.meta?.toolOutput ?? "") &&
						toolOutputTruncated ===
							Boolean(message.meta?.toolOutputTruncated) &&
						toolDetachable === message.meta?.toolDetachable
					) {
						return message;
					}
					return {
						...message,
						meta: {
							...message.meta,
							toolOutput: merged.output,
							toolOutputTruncated,
							...(toolDetachable !== undefined ? { toolDetachable } : {}),
						},
					};
				}),
			);
		}
		const transcript = pendingStreamTranscriptRef.current;
		if (transcript) {
			pendingStreamTranscriptRef.current = "";
			setRawTranscript((prev) => `${prev}${transcript}`);
		}
		commitTelemetry();
	}, [appendMessageContent, appendMessageReasoning, commitTelemetry]);

	const schedulePendingStreamFlush = useCallback(() => {
		if (streamFlushTimerRef.current !== null) {
			return;
		}
		streamFlushTimerRef.current = setTimeout(() => {
			streamFlushTimerRef.current = null;
			flushPendingStream();
		}, STREAM_FLUSH_INTERVAL_MS);
	}, [flushPendingStream]);

	const discardPendingStream = useCallback(() => {
		if (streamFlushTimerRef.current !== null) {
			clearTimeout(streamFlushTimerRef.current);
			streamFlushTimerRef.current = null;
		}
		pendingStreamTextRef.current = new Map();
		pendingStreamReasoningRef.current = new Map();
		pendingToolOutputRef.current = new Map();
		pendingStreamTranscriptRef.current = "";
	}, []);

	useEffect(() => {
		return () => {
			if (streamFlushTimerRef.current !== null) {
				clearTimeout(streamFlushTimerRef.current);
			}
		};
	}, []);

	// ---- Process context ----

	const applyProcessContext = useCallback(async () => {
		const requestId = workspaceSelectionRequestRef.current;
		try {
			const ctx = await desktopClient.invoke<ProcessContext>(
				"get_process_context",
				{ environmentId },
			);
			if (ctx.environmentId !== environmentId) {
				return;
			}
			if (ctx.homeDir) {
				registerHostHomeDirectory(ctx.homeDir);
			}
			if (ctx.taskWorktreeRoot) {
				registerTaskWorktreeRoot(ctx.taskWorktreeRoot);
			}
			const rememberedWorkspace =
				readWorkspaceSelectionFromWindow(environmentId).lastWorkspace;
			const validation = rememberedWorkspace
				? await desktopClient
						.invoke<{ environmentId: string; valid: boolean }>(
							"validate_workspace_directory",
							{
								environmentId,
								path: rememberedWorkspace,
							},
						)
						.catch(() => ({ valid: false }))
				: { valid: false };
			if (
				"environmentId" in validation &&
				validation.environmentId !== environmentId
			) {
				return;
			}
			if (requestId !== workspaceSelectionRequestRef.current) {
				return;
			}
			setConfig((prev) => {
				const currentWorkspace = (prev.workspaceRoot || prev.cwd || "").trim();
				const selectionChangedWhileLoading = Boolean(
					currentWorkspace &&
						normalizeWorkspacePath(currentWorkspace) !==
							normalizeWorkspacePath(rememberedWorkspace),
				);
				const workspace = selectionChangedWhileLoading
					? currentWorkspace
					: validation.valid === true
						? rememberedWorkspace
						: ctx.workspaceRoot || ctx.cwd;
				return {
					...prev,
					environmentId,
					workspaceRoot: workspace,
					cwd: workspace,
				};
			});
		} catch {
			// Ignore in non-Tauri mode.
		}
	}, [environmentId]);

	useEffect(() => {
		void applyProcessContext();
	}, [applyProcessContext]);

	// ---- Diff / approval effects ----

	useEffect(() => {
		if (!sessionId) {
			setFileDiffs([]);
			setDiffSummary(EMPTY_DIFF_SUMMARY);
			setDiffFromWorkspace(false);
			setPendingToolApprovals([]);
			setPendingAskQuestions([]);
			setPromptsInQueue([]);
			return;
		}
		void refreshSessionDiffSummary(sessionId);
		void refreshPromptsInQueue(sessionId);
	}, [
		refreshPromptsInQueue,
		refreshSessionDiffSummary,
		sessionId,
		setPromptsInQueue,
	]);

	// Fallback for sessions with no tool events in the hook log (e.g. sessions
	// recorded before tool_call/tool_result hook logging existed): rebuild the
	// diff state from the tool messages themselves.
	useEffect(() => {
		// Rogue Agent build 24: once the counts come from the real files, an
		// empty list means "nothing differs now", so do not refill it from the
		// chat's edit history.
		if (!sessionId || fileDiffs.length > 0 || diffFromWorkspace) {
			return;
		}
		const events = diffEventsFromMessages(messages, sessionId);
		if (events.length === 0) {
			return;
		}
		const diffState = buildSessionDiffState(events, sessionDiffCwd);
		if (diffState.fileDiffs.length === 0) {
			return;
		}
		setFileDiffs(diffState.fileDiffs);
		setDiffSummary(diffState.summary);
	}, [sessionId, messages, fileDiffs.length, sessionDiffCwd, diffFromWorkspace]);

	useEffect(() => {
		const activeSessionId = sessionId;
		setPendingToolApprovals([]);
		setPendingAskQuestions([]);
		if (!activeSessionId) {
			return;
		}
		let cancelled = false;

		// Read what is waiting in the helper. Live events are not replayed after
		// a dropped connection (wave 13, item 11), so this also runs again when
		// the connection comes back. An answer is dropped if the session changed
		// or a live event arrived while it was on the way (it would be older).
		const poll = (reconnect: boolean) => {
			const revision = pendingRevisionRef.current;
			const current = () =>
				!cancelled &&
				(!reconnect || activeSessionIdRef.current === activeSessionId) &&
				pendingRevisionRef.current === revision;
			void desktopClient
				.invoke<ToolApprovalRequestItem[]>("poll_tool_approvals", {
					environmentId,
					sessionId: activeSessionId,
					limit: 20,
				})
				.then((pending) => {
					if (current() && Array.isArray(pending)) {
						setPendingToolApprovals(pending);
					}
				})
				.catch(() => {});

			void desktopClient
				.invoke<AskQuestionRequestItem[]>("poll_ask_questions", {
					environmentId,
					sessionId: activeSessionId,
				})
				.then((pending) => {
					if (current() && Array.isArray(pending)) {
						setPendingAskQuestions(pending);
					}
				})
				.catch(() => {});
		};
		poll(false);

		let lastTransport: ChatTransportState | null = null;
		let lastTransportSeen = false;
		const unsubscribeTransportPoll = desktopClient.subscribeTransportState(
			(state) => {
				const wasConnected = lastTransport === "connected";
				lastTransport = state;
				// The first report only says where we are. A later change to
				// connected means events may have been missed.
				if (state === "connected" && lastTransportSeen && !wasConnected) {
					poll(true);
				}
				lastTransportSeen = true;
			},
		);

		const unsubscribe = subscribeToEnvironment(
			"tool_approval_state",
			(payload) => {
				if (!payload || typeof payload !== "object") return;
				const record = payload as {
					sessionId?: string;
					items?: ToolApprovalRequestItem[];
				};
				if (record.sessionId !== activeSessionId) return;
				pendingRevisionRef.current += 1;
				setPendingToolApprovals(
					Array.isArray(record.items) ? record.items : [],
				);
			},
		);

		return () => {
			cancelled = true;
			unsubscribe();
			unsubscribeTransportPoll();
		};
	}, [environmentId, sessionId, subscribeToEnvironment]);

	useEffect(() => {
		return subscribeToEnvironment("ask_question_requested", (payload) => {
			if (!payload || typeof payload !== "object") return;
			const item = payload as AskQuestionRequestItem;
			if (
				item.sessionId !== activeSessionIdRef.current ||
				!item.requestId ||
				!item.question ||
				!Array.isArray(item.options)
			) {
				return;
			}
			pendingRevisionRef.current += 1;
			setPendingAskQuestions((prev) => {
				if (prev.some((existing) => existing.requestId === item.requestId)) {
					return prev;
				}
				return [...prev, item];
			});
		});
	}, [subscribeToEnvironment]);

	useEffect(() => {
		return subscribeToEnvironment("ask_question_answered", (payload) => {
			if (!payload || typeof payload !== "object") return;
			const requestId = String(
				(payload as { requestId?: unknown }).requestId ?? "",
			).trim();
			if (!requestId) return;
			pendingRevisionRef.current += 1;
			setPendingAskQuestions((prev) =>
				prev.filter((item) => item.requestId !== requestId),
			);
		});
	}, [subscribeToEnvironment]);

	useEffect(() => {
		return subscribeToEnvironment("ask_question_cancelled", (payload) => {
			if (!payload || typeof payload !== "object") return;
			const requestId = String(
				(payload as { requestId?: unknown }).requestId ?? "",
			).trim();
			if (!requestId) return;
			pendingRevisionRef.current += 1;
			setPendingAskQuestions((prev) =>
				prev.filter((item) => item.requestId !== requestId),
			);
		});
	}, [subscribeToEnvironment]);

	useEffect(() => {
		return subscribeToEnvironment("prompts_in_queue_state", (payload) => {
			if (!payload || typeof payload !== "object") return;
			const record = payload as {
				sessionId?: string;
				items?: PromptInQueue[];
			};
			if (record.sessionId !== activeSessionIdRef.current) return;
			setPromptsInQueue(Array.isArray(record.items) ? record.items : []);
		});
	}, [setPromptsInQueue, subscribeToEnvironment]);

	// Replies from plugin slash commands run by the sidecar. They are not part
	// of the persisted transcript, so surface them as a toast rather than a
	// message that canonical rehydration would drop.
	useEffect(() => {
		return subscribeToEnvironment("chat_command_output", (payload) => {
			if (!payload || typeof payload !== "object") return;
			const record = payload as {
				sessionId?: string;
				command?: string;
				text?: string;
			};
			if (record.sessionId !== activeSessionIdRef.current) return;
			const text = record.text?.trim();
			if (!text) return;
			toast({
				title: record.command ? `/${record.command}` : undefined,
				description: createElement(
					"span",
					{ className: "whitespace-pre-line" },
					text,
				),
			});
		});
	}, [subscribeToEnvironment]);

	// ---- Prompt acceptance (wave 13, item 4) ----

	// A follow-up sent behind a running turn (matchPrompt set) is accepted only
	// by its own queued-start event or its own reply; events of the older turn
	// say nothing about it (wave 14, item 17). A first prompt (matchPrompt
	// null) is accepted by any event of its session.
	type AcceptanceWaiter = {
		sessionId: string;
		fn: () => void;
		matchPrompt: string | null;
	};
	const acceptanceWaitersRef = useRef<AcceptanceWaiter[]>([]);
	const runAcceptance = useCallback((waiter: AcceptanceWaiter) => {
		// Already reported (by an event, then again by the reply).
		if (!acceptanceWaitersRef.current.includes(waiter)) return;
		acceptanceWaitersRef.current = acceptanceWaitersRef.current.filter(
			(w) => w !== waiter,
		);
		try {
			waiter.fn();
		} catch {
			// A broken callback must not stop the chat.
		}
	}, []);
	const flushAcceptance = useCallback(
		(forSessionId: string, queuedStartPrompt?: string) => {
			for (const waiter of [...acceptanceWaitersRef.current]) {
				if (waiter.sessionId !== forSessionId) continue;
				if (
					waiter.matchPrompt !== null &&
					waiter.matchPrompt !== queuedStartPrompt
				) {
					continue;
				}
				runAcceptance(waiter);
			}
		},
		[runAcceptance],
	);

	// ---- Incoming chunk handler ----

	const handleIncomingChunk = useCallback(
		(payload: AgentChunkEvent) => {
			if (!RELEVANT_STREAMS.has(payload.stream)) return;
			if (!shouldApplyStreamChunk(payload)) return;

			const listeningSessionId = activeSessionIdRef.current;
			if (!listeningSessionId || payload.sessionId !== listeningSessionId) {
				return;
			}
			lastLiveChunkAtRef.current = Date.now();
			// The runtime is already working on this session: a prompt that was
			// waiting to be confirmed has been taken.
			let queuedStartPrompt: string | undefined;
			if (payload.stream === "chat_queued_prompt_start") {
				try {
					const parsedStart = JSON.parse(payload.chunk) as { prompt?: unknown };
					if (typeof parsedStart.prompt === "string") {
						queuedStartPrompt = parsedStart.prompt.trim();
					}
				} catch {
					queuedStartPrompt = payload.chunk.trim();
				}
			}
			flushAcceptance(listeningSessionId, queuedStartPrompt);
			if (abortedRef.current) {
				if (payload.stream === "chat_queued_prompt_start") {
					abortedRef.current = false;
					clearAbortFallbackTimeout();
				} else if (payload.stream !== "chat_done") {
					return;
				}
			}
			// Model output means a pending resend went through.
			if (MODEL_OUTPUT_STREAMS.has(payload.stream)) {
				clearProviderRetryLabel();
			}
			// Visible output ends a "still thinking" notice; reasoning does not.
			if (
				VISIBLE_OUTPUT_STREAMS.has(payload.stream) ||
				payload.stream === "chat_done" ||
				(payload.stream === "chat_text" && payload.chunk.trim() !== "")
			) {
				clearReasoningRunawayLabel();
			}

			// --- Text stream (buffered) ---
			if (payload.stream === "chat_text") {
				const now = Date.now();
				const chunkLen = payload.chunk.length;
				const prev = telemetryRef.current;
				if (burstRef.current.mode !== "streaming") {
					burstRef.current = {
						mode: "streaming",
						startedAt: now,
						chars: chunkLen,
						slowSince: null,
					};
				} else {
					burstRef.current.chars += chunkLen;
				}
				const burstTokens = Math.floor(burstRef.current.chars / 4);
				const elapsedMs = now - burstRef.current.startedAt;
				const rollingTps =
					burstTokens >= 6 && elapsedMs >= 1_000
						? Math.round((burstTokens / (elapsedMs / 1000)) * 10) / 10
						: null;
				if (rollingTps !== null && rollingTps < 15 && burstTokens >= 20) {
					if (burstRef.current.slowSince === null) {
						burstRef.current.slowSince = now;
					}
				} else {
					burstRef.current.slowSince = null;
				}
				const slowBurstMs =
					burstRef.current.slowSince !== null
						? Math.max(0, now - burstRef.current.slowSince)
						: 0;
				const outputChars = prev.outputChars + chunkLen;
				telemetryRef.current = {
					...prev,
					phase: "streaming",
					lastEventAt: now,
					turnStartedAt: prev.turnStartedAt ?? now,
					outputChars,
					outputTokens: Math.max(prev.outputTokens, Math.round(outputChars / 4)),
					rollingTps,
					burstTokens,
					slowBurstMs,
					lastHeartbeatSource: "stream",
					lastHeartbeatAt: now,
				};
				let assistantId = activeAssistantMessageIdRef.current;
				if (!assistantId) {
					assistantId = makeId("assistant");
					addMessage({
						id: assistantId,
						sessionId: listeningSessionId,
						role: "assistant",
						content: "",
						createdAt: chunkCreatedAt(),
					});
					activeAssistantMessageIdRef.current = assistantId;
					setActiveAssistantMessageId(assistantId);
				}
				const pending = pendingStreamTextRef.current;
				pending.set(
					assistantId,
					(pending.get(assistantId) ?? "") + payload.chunk,
				);
				pendingStreamTranscriptRef.current += payload.chunk;
				schedulePendingStreamFlush();
				return;
			}

			if (payload.stream === "chat_reasoning") {
				let assistantId = activeAssistantMessageIdRef.current;
				if (!assistantId) {
					assistantId = makeId("assistant");
					addMessage({
						id: assistantId,
						sessionId: listeningSessionId,
						role: "assistant",
						content: "",
						createdAt: chunkCreatedAt(),
					});
					activeAssistantMessageIdRef.current = assistantId;
					setActiveAssistantMessageId(assistantId);
				}
				let parsed: ReasoningDeltaEvent = {};
				try {
					parsed = JSON.parse(payload.chunk) as ReasoningDeltaEvent;
				} catch {
					parsed = { text: payload.chunk };
				}
				if (parsed.text || parsed.redacted === true) {
					const now = Date.now();
					const chunkLen = (parsed.text ?? "").length;
					const prev = telemetryRef.current;
					if (burstRef.current.mode !== "thinking") {
						burstRef.current = {
							mode: "thinking",
							startedAt: now,
							chars: chunkLen,
							slowSince: null,
						};
					} else {
						burstRef.current.chars += chunkLen;
					}
					const burstTokens = Math.floor(burstRef.current.chars / 4);
					const elapsedMs = now - burstRef.current.startedAt;
					const rollingTps =
						burstTokens >= 6 && elapsedMs >= 1_000
							? Math.round((burstTokens / (elapsedMs / 1000)) * 10) / 10
							: null;
					if (rollingTps !== null && rollingTps < 15 && burstTokens >= 20) {
						if (burstRef.current.slowSince === null) {
							burstRef.current.slowSince = now;
						}
					} else {
						burstRef.current.slowSince = null;
					}
					const slowBurstMs =
						burstRef.current.slowSince !== null
							? Math.max(0, now - burstRef.current.slowSince)
							: 0;
					const reasoningChars = prev.reasoningChars + chunkLen;
					telemetryRef.current = {
						...prev,
						phase: "thinking",
						lastEventAt: now,
						turnStartedAt: prev.turnStartedAt ?? now,
						reasoningChars,
						reasoningTokens: Math.max(
							prev.reasoningTokens,
							Math.round(reasoningChars / 4),
						),
						rollingTps,
						burstTokens,
						slowBurstMs,
						lastHeartbeatSource: "stream",
						lastHeartbeatAt: now,
					};
					const pending = pendingStreamReasoningRef.current;
					const existing = pending.get(assistantId);
					pending.set(assistantId, {
						text: `${existing?.text ?? ""}${parsed.text ?? ""}`,
						redacted: (existing?.redacted ?? false) || parsed.redacted === true,
					});
					schedulePendingStreamFlush();
				}
				return;
			}

			if (payload.stream === "chat_tool_call_update") {
				let parsed: ToolCallUpdateEvent = {};
				try {
					parsed = JSON.parse(payload.chunk) as ToolCallUpdateEvent;
				} catch {
					return;
				}
				const toolCallId = parsed.toolCallId;
				const messageId = toolCallId
					? liveToolMessageIdsRef.current[toolCallId]
					: undefined;
				if (!messageId) return;
				const update =
					parsed.update &&
					typeof parsed.update === "object" &&
					!Array.isArray(parsed.update)
						? (parsed.update as Record<string, unknown>)
						: undefined;
				if (!update) return;
				const mcpProgressRaw = update.mcpProgress as
					| { progress?: unknown; total?: unknown; message?: unknown }
					| undefined;
				if (
					mcpProgressRaw &&
					typeof mcpProgressRaw === "object" &&
					typeof mcpProgressRaw.progress === "number"
				) {
					const now = Date.now();
					telemetryRef.current = {
						...telemetryRef.current,
						phase: "tool",
						lastEventAt: now,
						lastHeartbeatSource: "mcp",
						lastHeartbeatAt: now,
						mcpProgress: {
							progress: mcpProgressRaw.progress,
							...(typeof mcpProgressRaw.total === "number"
								? { total: mcpProgressRaw.total }
								: {}),
							...(typeof mcpProgressRaw.message === "string"
								? { message: mcpProgressRaw.message }
								: {}),
						},
					};
					commitTelemetry();
				}
				const stream = update.stream;
				const chunk =
					(stream === "stdout" || stream === "stderr") &&
					typeof update.chunk === "string"
						? update.chunk
						: "";
				const detachable =
					typeof update.detachable === "boolean"
						? update.detachable
						: undefined;
				const sourceTruncated = update.truncated === true;
				if (!chunk && detachable === undefined && !sourceTruncated) return;
				const pending = pendingToolOutputRef.current;
				const existing = pending.get(messageId);
				const now = Date.now();
				telemetryRef.current = {
					...telemetryRef.current,
					phase: "tool",
					lastEventAt: now,
					lastHeartbeatSource: "tool",
					lastHeartbeatAt: now,
				};
				const appended = appendCappedCommandOutput(existing?.text ?? "", chunk);
				pending.set(messageId, {
					text: appended.output,
					truncated: Boolean(
						existing?.truncated || appended.truncated || sourceTruncated,
					),
					detachable: detachable ?? existing?.detachable,
				});
				schedulePendingStreamFlush();
				return;
			}

			// Any non-delta event (tool calls, prompt starts, done markers) must
			// observe fully applied text, so drain the buffers first.
			flushPendingStream();

			if (payload.stream === "chat_media") {
				let parsed: unknown;
				try {
					parsed = JSON.parse(payload.chunk);
				} catch {
					return;
				}
				const media = ChatMessageMediaSchema.safeParse(parsed);
				if (!media.success) {
					console.warn(
						"[desktop:chat] Ignoring invalid generated media",
						media.error.flatten(),
					);
					return;
				}
				setMessages((prev) => {
					if (
						prev.some((message) =>
							message.media?.some((item) => item.id === media.data.id),
						)
					) {
						return prev;
					}
					return sliceMessages([
						...prev,
						{
							id: `media_${media.data.id}`,
							sessionId: listeningSessionId,
							role: "assistant",
							content: "",
							media: [media.data],
							createdAt: chunkCreatedAt(),
						},
					]);
				});
				activeAssistantMessageIdRef.current = null;
				setActiveAssistantMessageId(null);
				return;
			}

			if (payload.stream === "chat_queued_prompt_start") {
				activeTurnCostTrackerRef.current = { streamedCostUsd: 0 };
				turnEpochRef.current += 1;
				failureTurnGenerationRef.current += 1;
				setActivityLabel(null);
				// A new turn starts now: an error remembered from an earlier turn
				// must not be attributed to this one if it fails without detail.
				delete lastCoreErrorBySessionRef.current[listeningSessionId];
				let parsed: {
					promptId?: string;
					prompt?: string;
					transcriptReflected?: boolean;
					attachmentCount?: number;
					userImages?: string[];
				} = {};
				try {
					parsed = JSON.parse(payload.chunk) as {
						promptId?: string;
						prompt?: string;
						transcriptReflected?: boolean;
						attachmentCount?: number;
						userImages?: string[];
					};
				} catch {
					parsed = { prompt: payload.chunk };
				}
				const prompt = parsed.prompt?.trim() ?? "";
				const attachmentCount =
					typeof parsed.attachmentCount === "number"
						? parsed.attachmentCount
						: 0;
				const userImages = Array.isArray(parsed.userImages)
					? parsed.userImages.filter(
							(image): image is string => typeof image === "string",
						)
					: [];
				const attachedFileCount = Math.max(
					0,
					attachmentCount - userImages.length,
				);
				const userLabel =
					attachedFileCount > 0
						? `${prompt}${prompt.length > 0 ? "\n\n" : ""}[attached ${attachedFileCount} file${attachedFileCount === 1 ? "" : "s"}]`
						: prompt;
				const promptId = parsed.promptId?.trim();
				activeAssistantMessageIdRef.current = null;
				setActiveAssistantMessageId(null);
				clearLiveToolRefs();
				resetTelemetryForTurn(Date.now());
				setStatus("running");
				// The prompt just left the queue: drop it from the local snapshot
				// immediately. Waiting for the next server snapshot leaves a
				// window where turn completion still sees a stale busy queue and
				// keeps the composer on "Agent is working..." forever.
				setPromptsInQueue((prev) => {
					if (prev.length === 0) {
						return prev;
					}
					let index = promptId
						? prev.findIndex((item) => item.id === promptId)
						: -1;
					if (index === -1) {
						index = prev.findIndex(
							(item) => item.prompt === userLabel || item.prompt === prompt,
						);
					}
					if (index === -1) {
						return prev;
					}
					const next = [...prev.slice(0, index), ...prev.slice(index + 1)];
					promptsInQueueRef.current = next;
					return next;
				});
				// Reconnect may already have hydrated this user bubble, but the
				// queued-start lifecycle above still belongs to the new turn.
				if (
					!parsed.transcriptReflected &&
					(userLabel || userImages.length > 0)
				) {
					// Computed outside the updater: makeId() inside would mint a
					// different id on each StrictMode re-invocation.
					const userMessageId = promptId
						? `queued_user_${promptId}`
						: makeId("user");
					setMessages((prev) => {
						if (prev.some((message) => message.id === userMessageId)) {
							return prev;
						}
						const images = toChatMessageImages(userImages, userMessageId);
						// A prompt dispatched while the session was idle already has
						// an optimistic bubble from the send path; when the runtime
						// routes that prompt through its queue, this event describes
						// the same prompt. Re-key the optimistic bubble instead of
						// rendering the message a second time. Only bubbles whose
						// prompt is still in flight are eligible — a same-content
						// message left over from an earlier (e.g. cancelled) turn
						// must stay distinct from the new submission.
						// The first run of this updater consumes the outstanding id, so
						// a StrictMode re-run against the same `prev` must recognize the
						// bubble it already re-keyed rather than fall through to append.
						const priorRekeyedId =
							rekeyedOptimisticIdByMessageIdRef.current[userMessageId];
						for (let i = prev.length - 1; i >= 0; i--) {
							const candidate = prev[i];
							// Session start appends plugin warnings after the optimistic
							// bubble; look past them to the prompt.
							if (candidate.meta?.messageKind === "plugin_issue") {
								continue;
							}
							if (candidate.role !== "user") {
								break;
							}
							if (
								candidate.content === userLabel &&
								(outstandingOptimisticUserIdsRef.current.has(candidate.id) ||
									candidate.id === priorRekeyedId)
							) {
								outstandingOptimisticUserIdsRef.current.delete(candidate.id);
								rekeyedOptimisticIdByMessageIdRef.current[userMessageId] =
									candidate.id;
								// Preserve optimistic tracking across re-keying so failed sends remain visible.
								const cloudState = cloudOptimisticStatesRef.current.get(
									candidate.id,
								);
								if (cloudState) {
									cloudOptimisticStatesRef.current.delete(candidate.id);
									cloudOptimisticStatesRef.current.set(
										userMessageId,
										cloudState,
									);
								}
								const next = [...prev];
								next[i] = {
									...candidate,
									id: userMessageId,
									images: images.length > 0 ? images : candidate.images,
								};
								return sliceMessages(next);
							}
						}
						return sliceMessages([
							...prev,
							{
								id: userMessageId,
								sessionId: listeningSessionId,
								role: "user",
								content: userLabel,
								images: images.length > 0 ? images : undefined,
								createdAt: chunkCreatedAt(),
							},
						]);
					});
				}
				return;
			}

			// --- Core log ---
			if (payload.stream === "chat_core_log") {
				dispatchCoreLog(payload.chunk);
				// Plugin failures after the session started (setup and hooks run
				// on the first turn) are shown in the chat, not only logged.
				const pluginWarning = readPluginIssueWarning(payload.chunk);
				if (pluginWarning) {
					addMessage(makePluginIssueMessage(payload.sessionId, pluginWarning));
				}
				// Remember the latest error so a failed turn can explain itself:
				// the runtime reports the underlying cause (e.g. an auth failure)
				// here rather than on the turn-completion event.
				try {
					const parsed = JSON.parse(payload.chunk) as CoreLogChunk;
					if (
						parsed.level?.trim().toLowerCase() === "error" &&
						parsed.message?.trim()
					) {
						lastCoreErrorBySessionRef.current[payload.sessionId] =
							parsed.message.trim();
					}
					// An imported session's history is summarized before the first
					// model call; name that wait instead of showing "Thinking...".
					const summaryActivity = readImportedHistorySummaryActivity(
						parsed.metadata,
					);
					// The sidecar is re-creating the session on a restarted hub;
					// hold the turn open with a status instead of an error.
					const providerSignal = readProviderSignal(parsed.metadata);
					if (providerSignal) {
						providerSignalIdRef.current += 1;
						const signal: ProviderSignal = {
							...providerSignal,
							id: providerSignalIdRef.current,
							sessionId: payload.sessionId,
						};
						setProviderSignals((prev) => [...prev.slice(-19), signal]);
					}
					// The SDK or the agent loop is waiting to resend a failed
					// request: say so instead of "Thinking" until it goes through.
					const retryWait = readProviderRetryWait(parsed.metadata);
					if (retryWait?.phase === "started") {
						const label = describeProviderRetryWait(retryWait);
						providerRetryLabelRef.current = label;
						setProviderRetryCountdown({
							wait: retryWait,
							receivedAt: Date.now(),
							label,
						});
						setActivityLabel(label);
					} else if (retryWait?.phase === "finished") {
						clearProviderRetryLabel();
					}
					// The model wrote a tool call as text; the runtime already
					// sent its one corrective follow-up. Say so in the transcript.
					if (isPlainTextToolCallNotice(parsed.metadata)) {
						addMessage(makePlainTextToolCallMessage(payload.sessionId));
					}
					// Thinking past the threshold with no output: count it up in
					// the run strip, unless a provider resend wait is showing.
					const runaway = readReasoningRunaway(parsed.metadata);
					if (
						runaway?.phase === "started" &&
						providerRetryLabelRef.current === null
					) {
						const label = describeReasoningRunaway(runaway);
						reasoningRunawayLabelRef.current = label;
						setReasoningRunaway({
							notice: runaway,
							receivedAt: Date.now(),
							label,
						});
						setActivityLabel(label);
					} else if (runaway?.phase === "finished") {
						clearReasoningRunawayLabel();
					}
					const hubReconnect = (
						parsed.metadata as { hubReconnect?: unknown } | undefined
					)?.hubReconnect;
					if (hubReconnect === "started") {
						setActivityLabel("Reconnecting to the background service...");
					} else if (hubReconnect === "finished") {
						setActivityLabel(null);
					}
					if (summaryActivity) {
						setActivityLabel(
							summaryActivity.phase === "started"
								? summaryActivity.label
								: null,
						);
					}
				} catch {
					// Unstructured logs carry no level; nothing to remember.
				}
				return;
			}

			if (payload.stream === "chat_heartbeat") {
				let hb: { source?: unknown; ts?: unknown } = {};
				try {
					hb = JSON.parse(payload.chunk) as { source?: unknown; ts?: unknown };
				} catch {
					hb = {};
				}
				const now = Date.now();
				const src =
					hb.source === "openrouter" ||
					hb.source === "mcp" ||
					hb.source === "stream" ||
					hb.source === "tool"
						? hb.source
						: "openrouter";
				telemetryRef.current = {
					...telemetryRef.current,
					lastEventAt: now,
					lastHeartbeatSource: src,
					lastHeartbeatAt: now,
				};
				commitTelemetry();
				return;
			}

			if (payload.stream === "chat_usage") {
				let usage: ChatUsageEvent;
				try {
					usage = JSON.parse(payload.chunk) as ChatUsageEvent;
				} catch {
					return;
				}
				if (typeof usage.inputTokens === "number") {
					setTokensIn(usage.inputTokens);
					telemetryRef.current = {
						...telemetryRef.current,
						lastTurnInputTokens: usage.inputTokens,
					};
					commitTelemetry();
				}
				if (typeof usage.outputTokens === "number") {
					// Reasoning tokens are billed as output; show them as output.
					setTokensOut(usage.outputTokens + (usage.reasoningTokenCount ?? 0));
				}
				if (typeof usage.cacheReadTokens === "number") {
					setCacheReadTokens(usage.cacheReadTokens);
				}
				const cost = usage.cost;
				if (typeof cost === "number") {
					const tracker = activeTurnCostTrackerRef.current ?? {
						streamedCostUsd: 0,
					};
					tracker.streamedCostUsd += cost;
					const estimated =
						typeof usage.estimatedCost === "number" && usage.estimatedCost > 0
							? usage.estimatedCost
							: 0;
					if (estimated > 0) {
						tracker.streamedEstimatedUsd =
							(tracker.streamedEstimatedUsd ?? 0) + estimated;
						unpersistedEstimatedUsdRef.current += estimated;
						setEstimatedCostUsd((previous) => previous + estimated);
					}
					activeTurnCostTrackerRef.current = tracker;
					unpersistedCostUsdRef.current += cost;
					setTotalCostUsd((previous) => previous + cost);
				}
				if (
					typeof usage.reasoningTokenCount === "number" &&
					usage.reasoningTokenCount > 0
				) {
					const tracker = activeTurnCostTrackerRef.current ?? {
						streamedCostUsd: 0,
					};
					tracker.streamedReasoningTokens =
						(tracker.streamedReasoningTokens ?? 0) + usage.reasoningTokenCount;
					activeTurnCostTrackerRef.current = tracker;
				}
				if (typeof usage.servedBy === "string" && usage.servedBy) {
					const tracker = activeTurnCostTrackerRef.current ?? {
						streamedCostUsd: 0,
					};
					tracker.servedBy = usage.servedBy;
					activeTurnCostTrackerRef.current = tracker;
				}
				return;
			}

			if (payload.stream === "chat_done") {
				setActivityLabel(null);
				burstRef.current = {
					mode: null,
					startedAt: 0,
					chars: 0,
					slowSince: null,
				};
				telemetryRef.current = {
					...telemetryRef.current,
					phase: "idle",
					mcpProgress: null,
					rollingTps: null,
					slowBurstMs: 0,
					burstTokens: 0,
				};
				commitTelemetry();
				// The turn is over: any optimistic bubble still registered was
				// consumed by a direct send and must not be re-keyed by a later
				// queued prompt that happens to repeat the same text. Clear
				// inside an updater so that when this event lands in the same
				// batch as its turn's chat_queued_prompt_start (fast-failing
				// turns), the re-key updater queued by that event still sees the
				// registered bubble and runs first. (Idempotent, so safe under
				// StrictMode's double-invoked updaters.)
				setMessages((prev) => {
					outstandingOptimisticUserIdsRef.current.clear();
					return prev;
				});
				clearLiveToolRefs();
				// Prompts that the runtime consumed from the queue (for example the
				// first prompt of a fresh session, which is queued while the
				// interactive loop is still starting) never resolve through the
				// send() RPC, so this stream event is the only turn-completion
				// signal. Without it the composer stays on "Agent is working..."
				// forever.
				let doneReason = "";
				let doneText = "";
				try {
					const parsed = JSON.parse(payload.chunk) as {
						reason?: string;
						text?: string;
					};
					doneReason = parsed.reason?.trim() ?? "";
					doneText = typeof parsed.text === "string" ? parsed.text.trim() : "";
				} catch {
					// Missing reason still means the turn ended.
				}
				if (doneReason === "error") {
					appendTurnFailureMessage(listeningSessionId, doneText);
				}
				// The remembered core error belongs to the turn that just ended.
				// Turn-start events also clear it, but they can be lost across a
				// transport interruption (websocket events are not replayed), so
				// clearing on turn end too keeps a stale error from ever being
				// attributed to a later turn's detail-less failure.
				delete lastCoreErrorBySessionRef.current[listeningSessionId];
				const nextStatus: ChatSessionStatus =
					doneReason === "aborted"
						? "cancelled"
						: doneReason === "error"
							? "failed"
							: // Prompts still waiting in the queue mean the session is
								// only between turns, not done: keep the composer in the
								// busy state until the queue drains.
								promptsInQueueRef.current.length > 0
								? "running"
								: "completed";
				setStatus(nextStatus);
				if (nextStatus === "running") {
					verifyQueueStillBusy(listeningSessionId);
				} else {
					turnSettledEpochRef.current = turnEpochRef.current;
					authoritativeStatusRevisionRef.current += 1;
					finalizeSettledTurn(listeningSessionId);
				}
				return;
			}

			// --- Tool call start ---
			if (payload.stream === "chat_tool_call_start") {
				let parsed: ToolCallStartEvent = {};
				try {
					parsed = JSON.parse(payload.chunk) as ToolCallStartEvent;
				} catch {
					return;
				}
				const toolName = parsed.toolName ?? "unknown_tool";
				const toolCallId = parsed.toolCallId ?? makeId("tool_call");
				const messageId = makeId("tool");
				liveToolMessageIdsRef.current[toolCallId] = messageId;
				liveToolInputsRef.current[toolCallId] = parsed.input;
				// Reset so text after this tool call gets a fresh assistant message
				activeAssistantMessageIdRef.current = null;
				setActiveAssistantMessageId(null);
				addMessage({
					id: messageId,
					sessionId: listeningSessionId,
					role: "tool",
					content: buildToolPayloadString({
						toolName,
						input: parsed.input,
						output: null,
					}),
					createdAt: chunkCreatedAt(),
					meta: {
						toolName,
						toolCallId,
						hookEventName: "tool_call_start",
					},
				});
				setToolCalls((prev) => prev + 1);
				const now = Date.now();
				burstRef.current = {
					mode: null,
					startedAt: 0,
					chars: 0,
					slowSince: null,
				};
				telemetryRef.current = {
					...telemetryRef.current,
					phase: "tool",
					lastEventAt: now,
					turnStartedAt: telemetryRef.current.turnStartedAt ?? now,
					rollingTps: null,
					slowBurstMs: 0,
					burstTokens: 0,
					mcpProgress: null,
				};
				commitTelemetry();
				return;
			}

			// --- Tool call end ---
			let parsed: ToolCallEndEvent = {};
			try {
				parsed = JSON.parse(payload.chunk) as ToolCallEndEvent;
			} catch {
				return;
			}
			const toolName = parsed.toolName ?? "unknown_tool";
			const toolCallId = parsed.toolCallId;
			const messageId = toolCallId
				? liveToolMessageIdsRef.current[toolCallId]
				: undefined;
			const now = Date.now();
			burstRef.current = {
				mode: null,
				startedAt: 0,
				chars: 0,
				slowSince: null,
			};
			telemetryRef.current = {
				...telemetryRef.current,
				phase: "prefilling",
				lastEventAt: now,
				rollingTps: null,
				slowBurstMs: 0,
				burstTokens: 0,
				mcpProgress: null,
			};
			commitTelemetry();
			const toolInput =
				parsed.input ??
				(toolCallId ? liveToolInputsRef.current[toolCallId] : undefined);
			if (toolCallId) {
				delete liveToolMessageIdsRef.current[toolCallId];
				delete liveToolInputsRef.current[toolCallId];
			}
			if (messageId) {
				// Single setMessages call replaces content + updates meta together.
				setMessages((prev) =>
					updateMessageById(prev, messageId, (msg) => ({
						...msg,
						// A tool that streamed its output through chat_tool_call_update
						// may finish without repeating it in `output`. Writing the absent
						// value would leave the payload result null, which
						// buildToolPresentation reads as "still running" — the finished
						// tool would go back to spinning. Fall back to the streamed
						// output, which flushPendingStream folded into meta.toolOutput
						// before this non-delta event was handled.
						content: buildToolPayloadString({
							toolName,
							input: toolInput,
							output: parsed.output ?? msg.meta?.toolOutput ?? null,
							error: parsed.error,
						}),
						meta: {
							...msg.meta,
							toolName,
							toolCallId,
							toolDetachable: false,
							hookEventName: "tool_call_end",
						},
					})),
				);
				return;
			}
			// Ignore unmatched tool end events so stale completions from the
			// previous turn do not get rendered under a newer streaming turn.
		},
		[
			addMessage,
			appendTurnFailureMessage,
			clearAbortFallbackTimeout,
			clearLiveToolRefs,
			clearProviderRetryLabel,
			clearReasoningRunawayLabel,
			finalizeSettledTurn,
			flushAcceptance,
			flushPendingStream,
			schedulePendingStreamFlush,
			shouldApplyStreamChunk,
			verifyQueueStillBusy,
			setPromptsInQueue,
		],
	);

	// ---- Transport / event subscriptions ----

	useEffect(() => {
		const unsubscribeTransport = desktopClient.subscribeTransportState(
			(state) => {
				setChatTransportState(state);
				setChatTransportError(desktopClient.getTransportError());
			},
		);
		const unsubscribeEvents = subscribeToEnvironment(
			"chat_event",
			(payload) => {
				if (payload && typeof payload === "object") {
					handleIncomingChunk(payload as AgentChunkEvent);
				}
			},
		);
		return () => {
			unsubscribeTransport();
			unsubscribeEvents();
		};
	}, [handleIncomingChunk, subscribeToEnvironment]);

	useEffect(() => {
		const unsubscribeStatus = subscribeToEnvironment(
			"chat_session_status",
			(payload) => {
				if (!payload || typeof payload !== "object") {
					return;
				}
				const record = payload as {
					sessionId?: string;
					status?: string;
				};
				const targetSessionId = record.sessionId?.trim();
				if (
					!targetSessionId ||
					targetSessionId !== activeSessionIdRef.current
				) {
					return;
				}
				const nextStatus = record.status?.trim();
				if (!nextStatus) {
					return;
				}
				// Status events are projected asynchronously from the hub's
				// session record and can deliver a stale "running" after the
				// stream's chat_done already settled the turn. A genuinely new
				// turn always bumps the epoch (chat_queued_prompt_start) or
				// goes through the local submit paths, so while the epoch still
				// equals the settled epoch a "running" here can only be stale.
				if (
					nextStatus === "running" &&
					(abortedRef.current ||
						turnEpochRef.current === turnSettledEpochRef.current)
				) {
					return;
				}
				// The reverse case: the hub publishes the session record's status
				// as soon as the session is created, before the first prompt's
				// run starts, so an "idle" that lands while a local submission is
				// still in flight predates the run it is about to start. Applying
				// it flipped the composer and the request indicator from
				// "starting" to idle and back for a frame on every new task. The
				// submission owns status until it hands off (the queued-start
				// event, or its own completion for a blocking send). Only "idle"
				// is held back: a terminal status (failed, aborted) during a
				// submission is real and must still unstick the UI even if the
				// send response never arrives.
				if (nextStatus === "idle" && activePromptSubmissionsRef.current > 0) {
					return;
				}
				authoritativeStatusRevisionRef.current += 1;
				setStatus(
					(nextStatus === "provisioning"
						? "starting"
						: nextStatus === "aborted"
							? "cancelled"
							: nextStatus) as ChatSessionStatus,
				);
			},
		);
		const unsubscribeEnded = subscribeToEnvironment(
			"chat_session_ended",
			(payload) => {
				if (!payload || typeof payload !== "object") {
					return;
				}
				const record = payload as {
					sessionId?: string;
					reason?: string;
				};
				const targetSessionId = record.sessionId?.trim();
				if (
					!targetSessionId ||
					targetSessionId !== activeSessionIdRef.current
				) {
					return;
				}
				// The Hub publishes the terminal event before the blocking send RPC
				// returns. Keep the streamed message id until that reply can reconcile
				// its full text into the same bubble; the send's finally block clears it.
				if (!pendingDirectSendSessionIdsRef.current.has(targetSessionId)) {
					activeAssistantMessageIdRef.current = null;
					setActiveAssistantMessageId(null);
				}
				clearLiveToolRefs();
				turnSettledEpochRef.current = turnEpochRef.current;
				const endReason = record.reason?.trim() || "idle";
				if (endReason === "error" || endReason === "failed") {
					appendTurnFailureMessage(targetSessionId, "");
				}
				authoritativeStatusRevisionRef.current += 1;
				setStatus(
					(endReason === "aborted"
						? "cancelled"
						: endReason) as ChatSessionStatus,
				);
				finalizeSettledTurn(targetSessionId);
			},
		);
		const unsubscribeRehydrated = desktopClient.subscribe(
			"cloud_session_rehydrated",
			(payload) => {
				if (!payload || typeof payload !== "object") return;
				const record = payload as {
					sessionId?: string;
					status?: string;
					messages?: ChatMessage[];
					transcriptKnown?: boolean;
				};
				const targetSessionId = record.sessionId?.trim();
				if (
					!targetSessionId ||
					targetSessionId !== activeSessionIdRef.current
				) {
					return;
				}
				if (!Array.isArray(record.messages)) return;
				const rehydratedMessages = record.messages;
				const nextStatus = record.status?.trim();
				// A locally submitted turn owns status and live routing until its RPC
				// settles. A reconnect snapshot may describe the preceding turn.
				const previousUserIds =
					cloudTranscriptUserIdsRef.current[targetSessionId] ?? new Set();
				const snapshotNewUserCounts = userMessageCounts(
					rehydratedMessages.filter(
						(message) => !previousUserIds.has(message.id),
					),
				);
				const liveNewUserCounts = userMessageCounts(
					messagesRef.current.filter(
						(message) => !previousUserIds.has(message.id),
					),
				);
				const snapshotHasNewUserMessage = Array.from(
					snapshotNewUserCounts,
				).some(
					([content, count]) => count > (liveNewUserCounts.get(content) ?? 0),
				);
				const reflectedPromptBudget = new Map(snapshotNewUserCounts);
				const hasUnreflectedOptimisticPrompt = messagesRef.current.some(
					(message) => {
						if (!outstandingOptimisticUserIdsRef.current.has(message.id))
							return false;
						const content = comparableUserContent(message.content);
						const count = reflectedPromptBudget.get(content) ?? 0;
						if (count === 0) return true;
						reflectedPromptBudget.set(content, count - 1);
						return false;
					},
				);
				const localSubmissionActive =
					activePromptSubmissionsRef.current > 0 ||
					hasUnreflectedOptimisticPrompt;
				const snapshotBusy =
					nextStatus === "running" || nextStatus === "pending";
				applyCloudSnapshotMessages({
					sessionId: targetSessionId,
					messages: rehydratedMessages,
					transcriptKnown: record.transcriptKnown,
					preserveUnmatchedLive: snapshotBusy || localSubmissionActive,
					preserveLiveRouting: snapshotBusy || localSubmissionActive,
				});
				if (!snapshotBusy && localSubmissionActive) return;
				if (!snapshotBusy) {
					clearLiveToolRefs();
				}
				const mappedStatus = mapCloudRuntimeStatus(nextStatus);
				if (
					mappedStatus === "running" &&
					turnEpochRef.current === turnSettledEpochRef.current &&
					!snapshotHasNewUserMessage
				) {
					return;
				}
				if (mappedStatus) {
					authoritativeStatusRevisionRef.current += 1;
					setStatus(mappedStatus);
				}
			},
		);
		const unsubscribeSyncFailed = desktopClient.subscribe(
			"cloud_session_sync_failed",
			(payload) => {
				if (!payload || typeof payload !== "object") return;
				const record = payload as { sessionId?: string; message?: string };
				if (record.sessionId?.trim() !== activeSessionIdRef.current) return;
				// Sync failures carry sidecar CloudSessionError messages (e.g.
				// signed-out reconnects); show the human text, not the envelope.
				setError(
					humanizeCloudSessionError(record.message?.trim() || "") ||
						"Cloud session history could not be refreshed. Live updates are still connected.",
				);
			},
		);
		return () => {
			unsubscribeStatus();
			unsubscribeEnded();
			unsubscribeRehydrated();
			unsubscribeSyncFailed();
		};
	}, [
		appendTurnFailureMessage,
		applyCloudSnapshotMessages,
		clearLiveToolRefs,
		finalizeSettledTurn,
		subscribeToEnvironment,
	]);

	// ---- Stale-stream fallback for attached sessions ----
	// Scheduled/automation runs execute on a session host whose events are
	// not projected through the hub's live pipeline (and with several hub
	// daemons sharing cron.db, a different daemon can claim the run
	// entirely), so an attached session can sit at "running" with a dead
	// event stream — stuck on the thinking shimmer until a remount re-reads
	// history. While an attached session is busy and the stream is quiet,
	// poll canonical history and the session record so the transcript and
	// status heal in place. A locally driven turn keeps chunks flowing, so
	// the quiet-window guard keeps this fallback out of the way there.
	useEffect(() => {
		if (!sessionId) {
			return;
		}
		if (!BUSY_STATUSES.has(status)) {
			return;
		}
		let cancelled = false;
		let polling = false;
		const poll = async () => {
			if (cancelled || polling) {
				return;
			}
			if (Date.now() - lastLiveChunkAtRef.current < STALE_STREAM_QUIET_MS) {
				return;
			}
			// An assistant bubble mid-stream means the live pipeline works;
			// canonical history could lag behind it.
			if (activeAssistantMessageIdRef.current) {
				return;
			}
			// A locally driven turn is in flight (submit/queue bumps the epoch;
			// settling closes it). Its optimistic user bubble carries the raw
			// prompt while canonical history stores it wrapped in a
			// user_input envelope, so replacing state mid-turn desyncs the
			// rekey bookkeeping and the stream then appends a duplicate
			// bubble. The fallback exists for externally driven runs
			// (schedules, other clients) — stay inert until the local turn
			// settles.
			if (
				turnEpochRef.current !== turnSettledEpochRef.current ||
				outstandingOptimisticUserIdsRef.current.size > 0
			) {
				return;
			}
			polling = true;
			try {
				const pollStartedAt = Date.now();
				const statusRevision = authoritativeStatusRevisionRef.current;
				const isCloudSession = config.executionTarget === "cloud";
				const readMessages = () =>
					desktopClient
						.invoke<ChatMessage[]>("read_session_messages", {
							environmentId,
							sessionId,
							maxMessages: MAX_MESSAGES,
						})
						.catch(() => null);
				const recordPromise = desktopClient
					.invoke<{ status?: string } | null>("get_discovered_session", {
						environmentId,
						sessionId,
					})
					.catch(() => null);
				// Refresh cached cloud readiness before history can attach.
				const [historyMessages, record] = await Promise.all([
					isCloudSession ? recordPromise.then(readMessages) : readMessages(),
					recordPromise,
				]);
				if (
					cancelled ||
					authoritativeStatusRevisionRef.current !== statusRevision ||
					activeSessionIdRef.current !== sessionId ||
					// The live stream resumed (or a local turn started) while
					// the poll was in flight; live state is fresher than the
					// snapshot we just read.
					Date.now() - lastLiveChunkAtRef.current < STALE_STREAM_QUIET_MS ||
					activeAssistantMessageIdRef.current ||
					turnEpochRef.current !== turnSettledEpochRef.current ||
					outstandingOptimisticUserIdsRef.current.size > 0
				) {
					return;
				}
				if (Array.isArray(historyMessages) && historyMessages.length > 0) {
					const mergedMessages = mergeHydratedMessagesWithLive({
						hydrated: historyMessages,
						current: messagesRef.current,
						sessionId,
						hydrationStartedAt: pollStartedAt,
					});
					// Same as hydration: canonical rows may have replaced live
					// tool rows, so rebuild the tool routing keys or later
					// tool events would append instead of updating in place.
					const liveToolState = deriveLiveToolState(mergedMessages);
					liveToolMessageIdsRef.current = liveToolState.messageIds;
					liveToolInputsRef.current = liveToolState.inputs;
					setMessages(mergedMessages);
				}
				// The record is the authority here: the sessions this poll
				// serves have a live host maintaining their record, and it
				// flips to a terminal status when the run ends. Transcript
				// inference (inferHydratedChatStatus) would misread a mid-run
				// snapshot ending on assistant narration as finished, hiding
				// the working indicator and disarming this poll.
				const nextStatus = record?.status?.trim();
				if (nextStatus) {
					const mappedStatus = isCloudSession
						? mapCloudRuntimeStatus(nextStatus)
						: mapSessionRecordStatus(nextStatus as SessionHistoryStatus);
					if (!mappedStatus) return;
					// Sandbox readiness must not replace runtime activity or stop
					// retries before a successful history read establishes attachment.
					if (
						isCloudSession &&
						mappedStatus === "idle" &&
						(historyMessages === null ||
							(status !== "starting" &&
								(nextStatus === "ready" || nextStatus === "active")))
					) {
						return;
					}
					if (abortedRef.current && mappedStatus === "running") {
						return;
					}
					if (isCloudSession && nextStatus === "expired") {
						setIsCloudSessionExpired(true);
						setPromptsInQueue([]);
					}
					authoritativeStatusRevisionRef.current += 1;
					setStatus(mappedStatus);
				}
			} finally {
				polling = false;
			}
		};
		const interval = window.setInterval(
			() => void poll(),
			STALE_STREAM_POLL_INTERVAL_MS,
		);
		return () => {
			cancelled = true;
			window.clearInterval(interval);
		};
	}, [
		config.executionTarget,
		hydratedHistorySessionId,
		sessionId,
		status,
		setPromptsInQueue,
		environmentId,
	]);

	// Wave 14, item 8: after a dropped connection, ask the helper for the real
	// status, transcript and queue of the session and use that. Runs when the
	// link comes back, and again every few seconds in case that event was
	// missed. An answer is dropped if the session was reset or changed, or a
	// live event started a newer turn, while it was on the way.
	useEffect(() => {
		if (!outcomeUnknown) return;
		let cancelled = false;
		let busy = false;
		const reconcile = async () => {
			const info = outcomeUnknownRef.current;
			if (cancelled || busy || !info) return;
			busy = true;
			try {
				const stillOurs = () =>
					!cancelled &&
					outcomeUnknownRef.current === info &&
					activeSessionIdRef.current === info.sessionId &&
					resetGenerationRef.current === info.resetGeneration;
				const startedAt = Date.now();
				const [record, history] = await Promise.all([
					desktopClient
						.invoke<{ status?: string } | null>("get_discovered_session", {
							environmentId,
							sessionId: info.sessionId,
						})
						.catch(() => null),
					desktopClient
						.invoke<ChatMessage[]>("read_session_messages", {
							environmentId,
							sessionId: info.sessionId,
							maxMessages: MAX_MESSAGES,
						})
						.catch(() => null),
				]);
				if (!stillOurs()) {
					if (outcomeUnknownRef.current === info) {
						// The session was reset or changed: nothing to reconcile.
						outcomeUnknownRef.current = null;
						setOutcomeUnknown(false);
					}
					return;
				}
				if (Array.isArray(history)) {
					const proofs = unknownSendProofsRef.current;
					const keep: typeof proofs = [];
					const userMessages = history.filter((m) => m.role === "user");
					for (const proof of proofs) {
						// Wave 17 (B3): a send with no text (attachments only) cannot
						// be proven by matching text, and "" matches every message.
						const arrived =
							proof.text.trim().length > 0 &&
							proof.sessionId === info.sessionId &&
							// Wave 18 (B3): only messages after the ones that existed when
							// the send started can prove it arrived.
							userMessages
								.slice(proof.userMessagesBefore)
								.some(
									(m) =>
										typeof m.content === "string" &&
										m.content.includes(proof.text),
								);
						if (arrived) proof.fn();
						else keep.push(proof);
					}
					unknownSendProofsRef.current = keep;
				}
				// The helper did not answer: stay "unknown" and try again.
				const helperStatus = record?.status?.trim();
				if (!helperStatus || !Array.isArray(history)) return;
				// Live events began a newer turn: the stream is authoritative now.
				if (turnEpochRef.current !== info.epoch) {
					outcomeUnknownRef.current = null;
					setOutcomeUnknown(false);
					setError((current) =>
						current === OUTCOME_UNKNOWN_MESSAGE ? null : current,
					);
					return;
				}
				const mapped = mapSessionRecordStatus(
					helperStatus as SessionHistoryStatus,
				);
				if (!mapped) return;
				if (history.length > 0) {
					const merged = mergeHydratedMessagesWithLive({
						hydrated: history,
						current: messagesRef.current,
						sessionId: info.sessionId,
						hydrationStartedAt: startedAt,
					});
					const liveToolState = deriveLiveToolState(merged);
					liveToolMessageIdsRef.current = liveToolState.messageIds;
					liveToolInputsRef.current = liveToolState.inputs;
					setMessages(merged);
				}
				// The send that was waiting is gone, so nothing else will close
				// the turn: let the stale-stream fallback watch a run that is
				// still going, and mark a finished one settled.
				outstandingOptimisticUserIdsRef.current.clear();
				turnSettledEpochRef.current = turnEpochRef.current;
				activeAssistantMessageIdRef.current = null;
				setActiveAssistantMessageId(null);
				setHydratedHistorySessionId(info.sessionId);
				authoritativeStatusRevisionRef.current += 1;
				setStatus(mapped);
				outcomeUnknownRef.current = null;
				setOutcomeUnknown(false);
				setError((current) =>
					current === OUTCOME_UNKNOWN_MESSAGE ? null : current,
				);
				void refreshPromptsInQueue(info.sessionId);
			} finally {
				busy = false;
			}
		};
		// The first report only says where we are; a later change to connected
		// means the link came back.
		let lastState: ChatTransportState | null = null;
		let reportedOnce = false;
		const unsubscribe = desktopClient.subscribeTransportState((state) => {
			if (reportedOnce && state === "connected" && lastState !== "connected") {
				void reconcile();
			}
			lastState = state;
			reportedOnce = true;
		});
		const interval = window.setInterval(
			() => void reconcile(),
			STALE_STREAM_POLL_INTERVAL_MS,
		);
		return () => {
			cancelled = true;
			unsubscribe();
			window.clearInterval(interval);
		};
	}, [environmentId, outcomeUnknown, refreshPromptsInQueue]);

	// ---- Shared: start a new session via RPC ----

	const startSession = useCallback(
		async (
			validatedConfig: ChatSessionConfig,
			options: { preserveStatus?: boolean; initialPrompt?: string } = {},
		): Promise<string> => {
			hydrationRequestIdRef.current += 1;
			const resetGenerationAtStart = resetGenerationRef.current;
			setIsHydratingSession(false);
			// Settings > General "Ask before running commands and edits" applies
			// to sessions started from now on.
			const temporary = consumeTemporaryForNewSession();
			const boundConfig = {
				...validatedConfig,
				environmentId,
				autoApproveTools: autoApproveToolsForNewSession(),
				// Wave 22: Temporary chat reads and writes no memory.
				...(temporary ? { temporaryChat: temporary } : {}),
				// The specialist switched on in Settings or Ctrl+K.
				rules: rulesWithSpecialist(
					validatedConfig.rules,
					activeSpecialist(specialistsStore.get()),
				),
			};
			const payload = await postSession({
				action: "start",
				config: boundConfig,
				...(options.initialPrompt?.trim()
					? { prompt: options.initialPrompt.trim() }
					: {}),
			});
			if (
				payload.environmentId !== undefined &&
				payload.environmentId !== environmentId
			) {
				throw new Error(
					`Session started in environment ${payload.environmentId}, not ${environmentId}.`,
				);
			}
			const id = payload.sessionId;
			if (!id) throw new Error("Missing session id from server");
			if (resetGenerationRef.current !== resetGenerationAtStart) {
				// New chat was pressed while this session was starting: nobody owns
				// it any more. Shut it down and write nothing into the cleared chat.
				void postSession({ action: "abort", sessionId: id }).catch(() => undefined);
				throw new Error(RESET_DURING_START_MESSAGE);
			}
			sessionAutoApproveRef.current[id] = boundConfig.autoApproveTools;
			if (temporary) markTemporarySession(id);
			if (
				validatedConfig.executionTarget === "cloud" &&
				id !== validatedConfig.sessionId
			) {
				cloudTranscriptKnownRef.current[id] = true;
				cloudTranscriptUserIdsRef.current[id] = new Set();
			}
			const workspaceRoot =
				payload.workspaceRoot?.trim() || boundConfig.workspaceRoot.trim();
			const cwd =
				payload.cwd?.trim() || boundConfig.cwd?.trim() || workspaceRoot;
			if (!workspaceRoot || !cwd) {
				throw new Error("Missing resolved workspace from server");
			}
			setSessionId(id);
			setIsCloudSessionExpired(false);
			for (const warning of payload.pluginWarnings ?? []) {
				addMessage(makePluginIssueMessage(id, warning));
			}
			// Mark idle — not running — so the first sendPrompt is not queued.
			// The status transitions to "starting"/"running" once a prompt is
			// actually dispatched.
			if (!options.preserveStatus) {
				setStatus("idle");
			}
			workspaceSelectionRequestRef.current += 1;
			setConfig({
				...boundConfig,
				cwd,
				workspaceRoot,
			});
			setHydratedHistorySessionId(null);
			return id;
		},
		[addMessage, environmentId, postSession],
	);

	// ---- Actions ----

	const start = useCallback(
		async (nextConfig: ChatSessionConfig) => {
			const validation = validateConfig(
				{ ...nextConfig, environmentId },
				{
					hasActiveSession: Boolean(nextConfig.sessionId),
				},
			);
			if (!validation.parsed) {
				setErrorState(validation.error);
				return;
			}
			const parsed = validation.parsed;

			setError(null);
			setStatus("starting");
			setIsHydratingSession(false);
			abortedRef.current = false;
			clearAbortFallbackTimeout();
			discardPendingStream();
			setMessages([]);
			setRawTranscript("");
			resetCounters();
			setConfig(parsed);
			setHydratedHistorySessionId(null);
			setPromptsInQueue([]);

			try {
				const id = await startSession(parsed);
				addMessage({
					id: makeId("status"),
					sessionId: id,
					role: "status",
					content: `Session started: ${id}`,
					createdAt: Date.now(),
				});
			} catch (err) {
				setErrorState(errorMessage(err));
			}
		},
		[
			addMessage,
			clearAbortFallbackTimeout,
			discardPendingStream,
			environmentId,
			resetCounters,
			setErrorState,
			startSession,
			setPromptsInQueue,
		],
	);

	// Resolves to false when the runtime never took the prompt (a failure
	// before dispatch, or a provider switch / OAuth refresh that threw before
	// the turn began) so the caller can hand the text back to the composer.
	const sendPrompt = useCallback(
		async (
			prompt: string,
			attachedFiles: File[] = [],
			options?: {
				/** Start the session in a fresh git worktree of the current workspace. */
				inNewWorktree?: boolean;
				/**
				 * Called once the runtime has taken the prompt: its send reply came
				 * back ok, or it already streams events for this session. Until then
				 * the caller keeps its own saved copy (wave 13, item 4).
				 */
				onAccepted?: () => void;
				/**
				 * Called when the connection dropped before the helper answered, so
				 * nobody knows yet whether it took the prompt. The caller must keep
				 * its saved copy. `onAccepted` is then called later, only if the
				 * helper's transcript shows the prompt (wave 15, item 1).
				 */
				onOutcomeUnknown?: () => void;
				/**
				 * Called when the helper restarted during this send and the chat asks
				 * the user to send again (wave 16, f15). The caller puts the text back
				 * in the box and keeps its saved copy.
				 */
				onHubInterrupted?: () => void;
			},
		): Promise<boolean> => {
			if (isCloudSessionExpired) return false;
			const trimmed = prompt.trim();
			if (!trimmed && attachedFiles.length === 0) return true;
			// Wave 18 (B3): how many of the person's messages the chat already held,
			// so later proof must come from a message after these.
			const userMessagesBeforeSend = messagesRef.current.filter(
				(m) => m.role === "user",
			).length;

			setError(null);
			setLastFinishReason(null);
			setIsHydratingSession(false);
			abortedRef.current = false;
			clearAbortFallbackTimeout();
			const pendingSessionStart = sessionStartPromiseRef.current;
			let activeSessionId = sessionId ?? activeSessionIdRef.current;

			const validation = validateConfig(
				{ ...config, environmentId },
				{
					hasActiveSession: Boolean(activeSessionId),
				},
			);
			if (!validation.parsed) {
				setErrorState(validation.error, activeSessionId);
				return false;
			}
			let parsed = validation.parsed;
			const cancelGenerationAtSubmission = cancelGenerationRef.current;
			const submissionCancelled = () =>
				cancelGenerationRef.current !== cancelGenerationAtSubmission;
			const resetGenerationAtSubmission = resetGenerationRef.current;
			const submissionReset = () =>
				resetGenerationRef.current !== resetGenerationAtSubmission;
			let startedSessionHere = false;
			const hasEarlierPromptSubmission = activePromptSubmissionsRef.current > 0;
			activePromptSubmissionsRef.current += 1;
			let promptSubmissionFinished = false;
			let queuedSubmission: Promise<void> | undefined;
			let resolveQueuedSubmission: (() => void) | undefined;
			const finishPromptSubmission = () => {
				if (promptSubmissionFinished) return;
				promptSubmissionFinished = true;
				if (queuedSubmission) {
					pendingQueueSubmissionsRef.current.delete(queuedSubmission);
					resolveQueuedSubmission?.();
				}
				activePromptSubmissionsRef.current = Math.max(
					0,
					activePromptSubmissionsRef.current - 1,
				);
			};
			const precedingPromptDispatch = promptDispatchTailRef.current;
			let resolvePromptDispatch: (() => void) | undefined;
			const ownPromptDispatch = new Promise<void>((resolve) => {
				resolvePromptDispatch = resolve;
			});
			const promptDispatchTail = precedingPromptDispatch.then(
				() => ownPromptDispatch,
			);
			promptDispatchTailRef.current = promptDispatchTail;
			let promptDispatchReleased = false;
			const releasePromptDispatch = () => {
				if (promptDispatchReleased) return;
				promptDispatchReleased = true;
				resolvePromptDispatch?.();
			};
			void promptDispatchTail.then(() => {
				if (promptDispatchTailRef.current === promptDispatchTail) {
					promptDispatchTailRef.current = Promise.resolve();
				}
			});
			const now = Date.now();
			const serializedAttachmentsTask = serializeAttachments(
				attachedFiles,
			).then(
				(attachments) => ({ ok: true as const, attachments }),
				(error: unknown) => ({ ok: false as const, error }),
			);
			const attachedFileCount = attachedFiles.filter(
				(file) => !imageAttachmentMediaType(file),
			).length;
			const userLabel =
				attachedFileCount > 0
					? `${trimmed}${trimmed.length > 0 ? "\n\n" : ""}[attached ${attachedFileCount} file${attachedFileCount === 1 ? "" : "s"}]`
					: trimmed;
			const shouldQueue =
				Boolean(activeSessionId) &&
				(hasEarlierPromptSubmission ||
					Boolean(pendingSessionStart) ||
					BUSY_STATUSES.has(status));
			if (shouldQueue && activeSessionId) {
				queuedSubmission = new Promise<void>((resolve) => {
					resolveQueuedSubmission = resolve;
				});
				pendingQueueSubmissionsRef.current.set(
					queuedSubmission,
					activeSessionId,
				);
			}
			const turnCostTracker: TurnCostTracker | undefined = shouldQueue
				? undefined
				: { streamedCostUsd: 0 };
			const optimisticQueuedPromptId = shouldQueue
				? makeId("queued_prompt")
				: null;
			const optimisticUserMessageId = shouldQueue ? null : makeId("user");
			const plannedSessionId = activeSessionId ?? makeId("session");
			const markCloudOptimisticFailed = () => {
				if (!optimisticUserMessageId) return;
				const cloudOptimistic = cloudOptimisticStatesRef.current.get(
					optimisticUserMessageId,
				);
				if (cloudOptimistic) cloudOptimistic.state = "failed";
			};
			// The prompt never reached the runtime: retract its optimistic bubble
			// so the caller can hand the text back to the composer without the
			// transcript showing it as sent.
			const withdrawPrompt = () => {
				if (optimisticUserMessageId) {
					outstandingOptimisticUserIdsRef.current.delete(
						optimisticUserMessageId,
					);
					setMessages((prev) =>
						prev.filter((message) => message.id !== optimisticUserMessageId),
					);
				}
				return false;
			};
			// New chat was pressed while this send was still getting ready: the
			// chat it belonged to is gone, so nothing goes to the model and
			// nothing is written back. A session this send brought up is shut down.
			const standDownAfterReset = (sid: string | null): boolean => {
				finishPromptSubmission();
				if (sid && startedSessionHere) {
					void postSession({ action: "abort", sessionId: sid }).catch(() => undefined);
				}
				return false;
			};
			// Stop was pressed while this send was still getting ready: nothing
			// goes to the model, the prompt is handed back, and a session that
			// this send brought up is shut down.
			const standDownAfterStop = async (sid: string | null) => {
				if (optimisticQueuedPromptId) {
					setPromptsInQueue((prev) =>
						prev.filter((item) => item.id !== optimisticQueuedPromptId),
					);
				}
				markCloudOptimisticFailed();
				finishPromptSubmission();
				withdrawPrompt();
				if (!sid || !startedSessionHere) return false;
				let stopped = false;
				try {
					const response = await postSession({ action: "abort", sessionId: sid });
					stopped = response.ok === true;
				} catch {
					stopped = false;
				}
				if (
					activeSessionIdRef.current !== sid &&
					activeSessionIdRef.current !== plannedSessionId
				) {
					return false;
				}
				activeSessionIdRef.current = sid;
				abortedRef.current = false;
				clearAbortFallbackTimeout();
				if (stopped) {
					setStatus("cancelled");
				} else {
					setStatus("idle");
					setError(COULD_NOT_STOP_MESSAGE);
				}
				return false;
			};

			if (optimisticUserMessageId) {
				outstandingOptimisticUserIdsRef.current.add(optimisticUserMessageId);
				if (parsed.executionTarget === "cloud") {
					cloudOptimisticStatesRef.current.set(optimisticUserMessageId, {
						sessionId: plannedSessionId,
						state: "pending",
					});
				}
				failureTurnGenerationRef.current += 1;
				addMessage({
					id: optimisticUserMessageId,
					sessionId: plannedSessionId,
					role: "user",
					content: userLabel,
					createdAt: now,
				});
				turnEpochRef.current += 1;
				// Fresh turn: forget any error remembered from a previous turn so
				// a detail-less failure of this turn cannot pick it up.
				delete lastCoreErrorBySessionRef.current[plannedSessionId];
				activeSessionIdRef.current = plannedSessionId;
				activeAssistantMessageIdRef.current = null;
				setActiveAssistantMessageId(null);
				clearLiveToolRefs();
				resetTelemetryForTurn(now);
				setStatus("starting");
			} else if (optimisticQueuedPromptId) {
				// Invalidate any in-flight server queue double-check: its snapshot
				// predates this prompt and must not wipe the optimistic queue
				// entry or flip the session to completed.
				turnEpochRef.current += 1;
				setPromptsInQueue((prev) => [
					...prev,
					{
						id: optimisticQueuedPromptId,
						prompt: userLabel,
						steer: false,
					},
				]);
			}

			const failureGenerationAtSubmission = failureTurnGenerationRef.current;
			let sendTask: ReturnType<typeof postSession> | null = null;
			let acceptWaiter: AcceptanceWaiter | null = null;
			// The turn epoch at send-RPC dispatch time. chat_queued_prompt_start
			// bumps the epoch when the runtime starts consuming a queued prompt,
			// so a mismatch when the send response arrives means the stream has
			// already advanced this turn's lifecycle past the snapshot carried
			// by the response.
			let turnEpochAtDispatch = turnEpochRef.current;
			try {
				if (pendingSessionStart) {
					try {
						activeSessionId = await pendingSessionStart;
					} catch (err) {
						if (submissionReset()) {
							finishPromptSubmission();
							return false;
						}
						if (optimisticQueuedPromptId) {
							setPromptsInQueue((prev) =>
								prev.filter((item) => item.id !== optimisticQueuedPromptId),
							);
						}
						markCloudOptimisticFailed();
						reportSessionStartFailure(err, activeSessionId);
						finishPromptSubmission();
						return withdrawPrompt();
					}
				} else if (
					activeSessionId &&
					hydratedHistorySessionId === activeSessionId
				) {
					const startPromise = startSession(
						{
							...parsed,
							sessionId: activeSessionId,
						},
						{ preserveStatus: true },
					);
					sessionStartPromiseRef.current = startPromise;
					try {
						activeSessionId = await startPromise;
						startedSessionHere = true;
					} catch (err) {
						if (submissionReset()) {
							finishPromptSubmission();
							return false;
						}
						markCloudOptimisticFailed();
						reportSessionStartFailure(err, activeSessionId);
						finishPromptSubmission();
						return withdrawPrompt();
					} finally {
						if (sessionStartPromiseRef.current === startPromise) {
							sessionStartPromiseRef.current = null;
						}
					}
				}

				if (!activeSessionId) {
					// Worktree allocation is part of the pending start, so a prompt
					// submitted while it runs queues behind it instead of cutting a
					// second worktree and session.
					const startPromise =
						options?.inNewWorktree && parsed.executionTarget !== "cloud"
							? desktopClient
									.invoke<{ path: string }>("create_git_worktree", {
										cwd: parsed.cwd || parsed.workspaceRoot,
									})
									.catch((err) => {
										throw new Error(
											`Couldn't create a worktree: ${errorMessage(err)}`,
										);
									})
									.then(async (worktree) => {
										parsed = {
											...parsed,
											cwd: worktree.path,
											workspaceRoot: worktree.path,
										};
										try {
											return await startSession(
												{ ...parsed, sessionId: plannedSessionId },
												{ preserveStatus: true },
											);
										} catch (err) {
											// No session owns the worktree yet: drop it rather
											// than leave an orphan directory and branch behind.
											void desktopClient
												.invoke("remove_git_worktree", { path: worktree.path })
												.catch(() => undefined);
											throw err;
										}
									})
							: startSession(
									{
										...parsed,
										sessionId: plannedSessionId,
									},
									{
										preserveStatus: true,
										initialPrompt:
											parsed.executionTarget === "cloud"
												? userLabel
												: undefined,
									},
								);
					sessionStartPromiseRef.current = startPromise;
					try {
						activeSessionId = await startPromise;
						startedSessionHere = true;
					} catch (err) {
						if (submissionReset()) {
							finishPromptSubmission();
							return false;
						}
						if (activeSessionIdRef.current === plannedSessionId) {
							activeSessionIdRef.current = null;
						}
						markCloudOptimisticFailed();
						reportSessionStartFailure(err, null);
						finishPromptSubmission();
						return withdrawPrompt();
					} finally {
						if (sessionStartPromiseRef.current === startPromise) {
							sessionStartPromiseRef.current = null;
						}
					}
				}
				if (optimisticUserMessageId) {
					const cloudOptimistic = cloudOptimisticStatesRef.current.get(
						optimisticUserMessageId,
					);
					if (cloudOptimistic) {
						cloudOptimistic.sessionId = activeSessionId;
						// Use the server-assigned ID so snapshot merging preserves
						// the optimistic bubble, including a failed first send.
						if (activeSessionId && activeSessionId !== plannedSessionId) {
							const rekeyedSessionId = activeSessionId;
							setMessages((prev) =>
								updateMessageById(prev, optimisticUserMessageId, (message) => ({
									...message,
									sessionId: rekeyedSessionId,
								})),
							);
						}
					}
				}
				if (submissionReset()) return standDownAfterReset(activeSessionId);
				if (submissionCancelled()) return await standDownAfterStop(activeSessionId);
				const serializedAttachmentsResult = await serializedAttachmentsTask;
				if (submissionReset()) return standDownAfterReset(activeSessionId);
				if (submissionCancelled()) return await standDownAfterStop(activeSessionId);
				if (!serializedAttachmentsResult.ok) {
					markCloudOptimisticFailed();
					setErrorState(
						errorMessage(serializedAttachmentsResult.error),
						activeSessionId,
					);
					finishPromptSubmission();
					return withdrawPrompt();
				}
				const serializedAttachments = serializedAttachmentsResult.attachments;
				const hasAttachments =
					serializedAttachments.userImages.length > 0 ||
					serializedAttachments.userFiles.length > 0;
				if (
					optimisticUserMessageId &&
					serializedAttachments.userImages.length > 0
				) {
					const images = toChatMessageImages(
						serializedAttachments.userImages,
						optimisticUserMessageId,
					);
					if (images.length > 0) {
						setMessages((prev) =>
							updateMessageById(prev, optimisticUserMessageId, (message) => ({
								...message,
								images,
							})),
						);
					}
				}
				if (!shouldQueue) {
					activeSessionIdRef.current = activeSessionId;
					activeTurnCostTrackerRef.current = turnCostTracker ?? null;
					setStatus("starting");
				}
				await precedingPromptDispatch;
				if (submissionReset()) return standDownAfterReset(activeSessionId);
				if (submissionCancelled()) return await standDownAfterStop(activeSessionId);
				turnEpochAtDispatch = turnEpochRef.current;
				if (!shouldQueue) {
					pendingDirectSendSessionIdsRef.current.add(activeSessionId);
				}
				if (options?.onAccepted) {
					acceptWaiter = {
						sessionId: activeSessionId,
						fn: options.onAccepted,
						matchPrompt: hasEarlierPromptSubmission || shouldQueue ? trimmed : null,
					};
					acceptanceWaitersRef.current.push(acceptWaiter);
				}
				sendTask = postSession({
					action: "send",
					sessionId: activeSessionId,
					prompt: trimmed,
					delivery: shouldQueue ? "queue" : undefined,
					config: parsed,
					attachments: hasAttachments ? serializedAttachments : undefined,
				});
			} finally {
				releasePromptDispatch();
			}
			if (!sendTask) {
				finishPromptSubmission();
				return withdrawPrompt();
			}
			let abortedReconcileEpoch: number | undefined;
			let replySuperseded = false;
			let promptTaken = true;
			const failureOwnerCurrent = () =>
				activeSessionIdRef.current === activeSessionId &&
				failureGenerationAtSubmission === failureTurnGenerationRef.current;
			const settleAbortedSend = () => {
				if (!abortedRef.current || !failureOwnerCurrent()) return false;
				if (
					authoritativeStatusRevisionRef.current ===
					abortStatusRevisionRef.current
				) {
					abortedReconcileEpoch = turnEpochRef.current;
					turnSettledEpochRef.current = turnEpochRef.current;
					setStatus("cancelled");
				}
				return true;
			};
			try {
				const payload = await sendTask;
				if (payload.ok && acceptWaiter) runAcceptance(acceptWaiter);
				if (payload.ok && payload.commandHandled) {
					// A plugin slash command (e.g. `/goal status`) was handled by
					// the sidecar without a turn: its reply arrives as a
					// chat_command_output toast, so retract the optimistic
					// bubble/queue entry and hand status back to the prior turn.
					if (optimisticQueuedPromptId) {
						setPromptsInQueue((prev) =>
							prev.filter((item) => item.id !== optimisticQueuedPromptId),
						);
					}
					withdrawPrompt();
					if (!shouldQueue && turnEpochRef.current === turnEpochAtDispatch) {
						turnSettledEpochRef.current = turnEpochRef.current;
						setStatus((prev) => (prev === "running" ? "running" : "idle"));
					}
					return true;
				}
				// A queued successor clears the abort flag before the old send's
				// aborted RPC reply can arrive. Its stream now owns the UI.
				if (
					payload.result?.finishReason === "aborted" &&
					!abortedRef.current &&
					turnEpochRef.current !== turnEpochAtDispatch
				) {
					replySuperseded = true;
					return true;
				}
				if (payload.ok && payload.queued) {
					if (settleAbortedSend()) return true;
					if (turnEpochRef.current !== turnEpochAtDispatch) {
						// The runtime already started consuming a queued prompt
						// (chat_queued_prompt_start bumped the epoch) while this
						// response was in flight: its queue snapshot predates the
						// dequeue and its "still queued" status is obsolete.
						// Applying them would resurrect a phantom queue entry and
						// could flip a turn that already completed via chat_done
						// back to "running" — wedging the composer forever. The
						// stream (chat_queued_prompt_start/chat_done and
						// prompts_in_queue_state) is authoritative from here on.
						return true;
					}
					applyPromptsInQueue(payload.promptsInQueue);
					setStatus("running");
					return true;
				}

				// The runtime drains the queue before it answers a blocking send,
				// so the next queued prompt's chat_queued_prompt_start can reach
				// the webview ahead of this response. That event bumps the epoch
				// and its turn owns the transcript from then on: its user bubble
				// exists only in live state until the runtime persists it at the
				// end of that turn, so replacing the transcript from a canonical
				// read here would erase it. The newer turn's own completion
				// reconciles history when it ends.
				const newerTurnOwnsTranscript = () =>
					turnEpochRef.current !== turnEpochAtDispatch;

				const result = payload.result as ChatApiResult | undefined;
				setLastFinishReason(result?.finishReason ?? null);
				applyPromptsInQueue(payload.promptsInQueue);
				if (settleAbortedSend()) return true;
				// On a failed run the runtime reports the error string in
				// result.text — it is not assistant content and must not be
				// rendered as an assistant bubble (canonical rehydration would
				// silently wipe it, leaving the user with a blank chat).
				const isErrorResult = result?.finishReason === "error";
				// A hub-restart notice is shown as its own bubble below.
				const assistantText =
					isErrorResult || result?.hubInterrupted
						? ""
						: (result?.text ?? "").trim();
				const fallbackAssistantTurn = extractAssistantTurnDataFromRpcMessages(
					result?.messages,
				);
				const rawAssistantText = assistantText || fallbackAssistantTurn.text;
				const resolvedAssistantText = rawAssistantText;
				if (resolvedAssistantText && !newerTurnOwnsTranscript()) {
					const assistantMessageId =
						activeAssistantMessageIdRef.current ?? makeId("assistant");
					activeAssistantMessageIdRef.current = assistantMessageId;
					setActiveAssistantMessageId(assistantMessageId);
					setMessages((prev) => {
						const updated = updateMessageById(
							prev,
							assistantMessageId,
							(msg) => ({ ...msg, content: resolvedAssistantText }),
						);
						if (updated !== prev) return updated;
						// The same words may already be on screen from streaming (a
						// generated image or tool call reset the live bubble): do not
						// add them a second time.
						if (findTurnAssistantBubbleWithText(prev, resolvedAssistantText)) {
							return prev;
						}
						return sliceMessages([
							...prev,
							{
								id: assistantMessageId,
								sessionId: activeSessionId,
								role: "assistant" as const,
								content: resolvedAssistantText,
								reasoning: fallbackAssistantTurn.reasoning || undefined,
								reasoningRedacted:
									fallbackAssistantTurn.reasoningRedacted || undefined,
								createdAt: now + 1,
							},
						]);
					});
				} else if (
					(fallbackAssistantTurn.reasoning ||
						fallbackAssistantTurn.reasoningRedacted) &&
					!newerTurnOwnsTranscript()
				) {
					const assistantMessageId =
						activeAssistantMessageIdRef.current ?? makeId("assistant");
					activeAssistantMessageIdRef.current = assistantMessageId;
					setActiveAssistantMessageId(assistantMessageId);
					setMessages((prev) => {
						const updated = updateMessageById(
							prev,
							assistantMessageId,
							(msg) => ({
								...msg,
								reasoning: fallbackAssistantTurn.reasoning || msg.reasoning,
								reasoningRedacted:
									fallbackAssistantTurn.reasoningRedacted ||
									msg.reasoningRedacted,
							}),
						);
						if (updated !== prev) return updated;
						return sliceMessages([
							...prev,
							{
								id: assistantMessageId,
								sessionId: activeSessionId,
								role: "assistant" as const,
								content: "",
								reasoning: fallbackAssistantTurn.reasoning || undefined,
								reasoningRedacted:
									fallbackAssistantTurn.reasoningRedacted || undefined,
								createdAt: now + 1,
							},
						]);
					});
				}
				const fallbackImages = fallbackAssistantTurn.images.flatMap(
					(candidate) => {
						const image = ChatMessageImageSchema.safeParse({
							id: makeId("generated_image"),
							...candidate,
						});
						return image.success ? [image.data] : [];
					},
				);
				if (fallbackImages.length > 0 && !newerTurnOwnsTranscript()) {
					const assistantMessageId =
						activeAssistantMessageIdRef.current ?? makeId("assistant");
					activeAssistantMessageIdRef.current = assistantMessageId;
					setActiveAssistantMessageId(assistantMessageId);
					setMessages((prev) => {
						const updated = updateMessageById(
							prev,
							assistantMessageId,
							(message) => {
								const existing = message.images ?? [];
								const additions = fallbackImages.filter(
									(image) =>
										!existing.some(
											(candidate) =>
												candidate.data === image.data &&
												candidate.mediaType === image.mediaType,
										),
								);
								return additions.length > 0
									? { ...message, images: [...existing, ...additions] }
									: message;
							},
						);
						if (updated !== prev) return updated;
						return sliceMessages([
							...prev,
							{
								id: assistantMessageId,
								sessionId: activeSessionId,
								role: "assistant" as const,
								content: resolvedAssistantText,
								images: fallbackImages,
								reasoning: fallbackAssistantTurn.reasoning || undefined,
								reasoningRedacted:
									fallbackAssistantTurn.reasoningRedacted || undefined,
								createdAt: now + 1,
							},
						]);
					});
				}
				const fallbackMedia = fallbackAssistantTurn.media;
				if (fallbackMedia.length > 0 && !newerTurnOwnsTranscript()) {
					setMessages((prev) => {
						const knownIds = new Set(
							prev.flatMap((message) =>
								(message.media ?? []).map((media) => media.id),
							),
						);
						const additions = fallbackMedia.filter(
							(media) => !knownIds.has(media.id),
						);
						return additions.length === 0
							? prev
							: sliceMessages([
									...prev,
									...additions.map((media, index) => ({
										id: `media_${media.id}`,
										sessionId: activeSessionId,
										role: "assistant" as const,
										content: "",
										media: [media],
										createdAt: now + 2 + index,
									})),
								]);
					});
				}
				const hasFallbackAssistantTurn =
					Boolean(resolvedAssistantText) ||
					Boolean(fallbackAssistantTurn.reasoning) ||
					fallbackAssistantTurn.reasoningRedacted ||
					fallbackImages.length > 0 ||
					fallbackMedia.length > 0;
				if (
					!hasFallbackAssistantTurn &&
					config.executionTarget !== "cloud" &&
					!newerTurnOwnsTranscript()
				) {
					// Recovery: load canonical messages if transport missed result text.
					// Cloud sessions hydrate through the snapshot path below instead.
					try {
						const historyMessages = await desktopClient.invoke<ChatMessage[]>(
							"read_session_messages",
							{
								environmentId,
								sessionId: activeSessionId,
								maxMessages: MAX_MESSAGES,
							},
						);
						if (historyMessages.length > 0 && !newerTurnOwnsTranscript()) {
							applyCanonicalHistory(activeSessionId, historyMessages);
						}
					} catch {
						// Keep optimistic state if hydration read fails.
					}
				}
				if (
					Array.isArray(result?.toolCalls) &&
					result.toolCalls.length > 0 &&
					!newerTurnOwnsTranscript()
				) {
					materializeToolMessagesFromResult({
						sessionId: activeSessionId,
						turnStartedAt: now,
						toolCalls: result.toolCalls,
					});
				}

				try {
					const historyMessages = await desktopClient.invoke<ChatMessage[]>(
						"read_session_messages",
						{
							environmentId,
							sessionId: activeSessionId,
							maxMessages: MAX_MESSAGES,
						},
					);
					if (historyMessages.length > 0 && !newerTurnOwnsTranscript()) {
						if (config.executionTarget === "cloud") {
							applyCloudSnapshotMessages({
								sessionId: activeSessionId,
								messages: historyMessages,
								preserveUnmatchedLive: true,
							});
						} else {
							const hasCanonicalAssistantTurn = historyMessages.some(
								(message) => message.role === "assistant",
							);
							if (!hasFallbackAssistantTurn || hasCanonicalAssistantTurn) {
								const assistantIndex = historyMessages.findLastIndex(
									(message) => message.role === "assistant",
								);
								const canonicalMessages =
									assistantIndex >= 0 && hasFallbackAssistantTurn
										? historyMessages.map((message, index) => {
												if (index !== assistantIndex) return message;
												const existingImages = message.images ?? [];
												const missingImages = fallbackImages.filter(
													(image) =>
														!existingImages.some(
															(candidate) =>
																candidate.data === image.data &&
																candidate.mediaType === image.mediaType,
														),
												);
												return {
													...message,
													content: message.content || resolvedAssistantText,
													reasoning:
														message.reasoning ||
														fallbackAssistantTurn.reasoning ||
														undefined,
													reasoningRedacted:
														message.reasoningRedacted ||
														fallbackAssistantTurn.reasoningRedacted ||
														undefined,
													images:
														missingImages.length > 0
															? [...existingImages, ...missingImages]
															: message.images,
												};
											})
										: historyMessages;
								applyCanonicalHistory(activeSessionId, canonicalMessages);
							}
						}
					}
				} catch {
					// Keep optimistic state if canonical hydration fails.
				}

				// Token / cost bookkeeping
				// Token figures and the per-message usage describe the turn that sent
				// this prompt. Once a newer turn owns the transcript they would
				// overwrite its counters and land on its bubble, so only the cost
				// (real money, added not replaced) is booked from a stale reply.
				const staleReply = newerTurnOwnsTranscript();
				const inputTokens = staleReply
					? undefined
					: (result?.usage?.inputTokens ?? result?.inputTokens);
				if (typeof inputTokens === "number") {
					setTokensIn(inputTokens);
				}
				const outputTokens = staleReply
					? undefined
					: (result?.usage?.outputTokens ?? result?.outputTokens);
				if (typeof outputTokens === "number") {
					setTokensOut(
						outputTokens + (turnCostTracker?.streamedReasoningTokens ?? 0),
					);
				}
				const resultCacheReadTokens = staleReply
					? undefined
					: (result?.usage?.cacheReadTokens ?? result?.cacheReadTokens);
				if (typeof resultCacheReadTokens === "number") {
					setCacheReadTokens(resultCacheReadTokens);
				}
				const totalCost =
					typeof result?.usage?.totalCost === "number"
						? result.usage.totalCost
						: undefined;
				const streamedTurnCostUsd = turnCostTracker?.streamedCostUsd ?? 0;
				if (activeTurnCostTrackerRef.current === turnCostTracker) {
					activeTurnCostTrackerRef.current = null;
				}
				if (typeof totalCost === "number") {
					const unstreamedCostUsd = totalCost - streamedTurnCostUsd;
					unpersistedCostUsdRef.current += unstreamedCostUsd;
					setTotalCostUsd((previous) => previous + unstreamedCostUsd);
				}
				const turnEstimatedCost =
					typeof result?.usage?.estimatedCost === "number"
						? result.usage.estimatedCost
						: (turnCostTracker?.streamedEstimatedUsd ?? undefined);
				if (typeof turnEstimatedCost === "number") {
					const unstreamedEstimated =
						turnEstimatedCost - (turnCostTracker?.streamedEstimatedUsd ?? 0);
					if (unstreamedEstimated !== 0) {
						unpersistedEstimatedUsdRef.current += unstreamedEstimated;
						setEstimatedCostUsd((previous) =>
							Math.max(0, previous + unstreamedEstimated),
						);
					}
				}
				const turnReasoningTokens = turnCostTracker?.streamedReasoningTokens;
				const assistantMessageId = activeAssistantMessageIdRef.current;
				if (
					assistantMessageId &&
					!staleReply &&
					(typeof inputTokens === "number" ||
						typeof outputTokens === "number" ||
						typeof resultCacheReadTokens === "number" ||
						typeof totalCost === "number")
				) {
					setMessages((prev) =>
						updateMessageById(prev, assistantMessageId, (msg) => ({
							...msg,
							meta: {
								...(msg.meta ?? {}),
								inputTokens:
									typeof inputTokens === "number"
										? inputTokens
										: msg.meta?.inputTokens,
								outputTokens:
									typeof outputTokens === "number"
										? outputTokens
										: msg.meta?.outputTokens,
								cacheReadTokens:
									typeof resultCacheReadTokens === "number"
										? resultCacheReadTokens
										: msg.meta?.cacheReadTokens,
								totalCost:
									typeof totalCost === "number"
										? totalCost
										: msg.meta?.totalCost,
								estimatedCost:
									typeof turnEstimatedCost === "number" && turnEstimatedCost > 0
										? turnEstimatedCost
										: msg.meta?.estimatedCost,
								reasoningTokens:
									typeof turnReasoningTokens === "number" &&
									turnReasoningTokens > 0
										? turnReasoningTokens
										: msg.meta?.reasoningTokens,
								providerId: config.provider,
								modelId: config.model,
								servedBy: turnCostTracker?.servedBy ?? msg.meta?.servedBy,
							},
						})),
					);
				}

				const hasQueuedFollowUps =
					Array.isArray(payload.promptsInQueue) &&
					payload.promptsInQueue.length > 0;
				if (settleAbortedSend()) return true;
				// A queued prompt that already started its turn owns status from here.
				const newerTurnOwnsStatus = newerTurnOwnsTranscript();
				if (payload.recoveredAfterDisconnect) {
					const recoveredStatus = mapCloudRuntimeStatus(payload.status);
					if (
						!newerTurnOwnsStatus &&
						recoveredStatus &&
						!(
							recoveredStatus === "running" &&
							turnEpochRef.current === turnSettledEpochRef.current
						)
					) {
						setStatus(recoveredStatus);
					}
				} else if (result?.finishReason === "error") {
					// On a failed run result.text is the runtime's error string
					// (never assistant content — see isErrorResult above), so it
					// is the best failure detail available. The reporter dedupes
					// against the chat_done stream path.
					const runError = (result?.text ?? "").trim();
					const toolError = Array.isArray(result?.toolCalls)
						? result.toolCalls.find((c) => c.error)?.error
						: undefined;
					appendTurnFailureMessage(
						activeSessionId,
						runError || toolError?.trim() || "",
						failureGenerationAtSubmission,
						parsed.provider,
						parsed.providerAuth,
					);
					if (!newerTurnOwnsStatus) {
						turnSettledEpochRef.current = turnEpochRef.current;
						setStatus("failed");
					}
					// A run that fails mid-turn always carries `messages` (the
					// user turn is persisted). The sidecar synthesizes a
					// messages-less error result when the runtime threw before
					// the turn began — e.g. the provider switch or OAuth refresh
					// failed — so the prompt never entered the session.
					if (!result.messages) {
						promptTaken = withdrawPrompt();
					}
				} else if (result?.finishReason === "aborted") {
					// Canonical history keeps a trailing error-role bubble until a
					// saved error replaces it, so the resend notice is not wiped
					// when the rebuilt session's history is applied.
					if (result.hubInterrupted) {
						// Wave 16 (f15): tell the caller so the typed text goes back in
						// the box and its saved copy is kept.
						options?.onHubInterrupted?.();
					}
					if (result.hubInterrupted && !newerTurnOwnsStatus) {
						setMessages((prev) =>
							sliceMessages([
								...prev,
								makeErrorChatMessage(activeSessionId, result.text, {
									messageKind: HUB_INTERRUPTED_MESSAGE_KIND,
								}),
							]),
						);
					}
					if (!newerTurnOwnsStatus) {
						turnSettledEpochRef.current = turnEpochRef.current;
						setStatus("cancelled");
					}
				} else if (newerTurnOwnsStatus) {
					// Leave status to the turn in flight.
				} else if (hasQueuedFollowUps) {
					setStatus("running");
				} else {
					turnSettledEpochRef.current = turnEpochRef.current;
					setStatus("completed");
				}
				void refreshSessionDiffSummary(activeSessionId);
			} catch (err) {
				if (settleAbortedSend()) return true;
				if (isTransportClosedError(err) && failureOwnerCurrent()) {
					// The connection dropped before the helper answered. The task
					// may be running, finished, or never started: do not call it
					// failed. The reconcile effect asks the helper once the link is
					// back (wave 14, item 8).
					outcomeUnknownRef.current = {
						sessionId: activeSessionId,
						epoch: turnEpochRef.current,
						resetGeneration: resetGenerationRef.current,
					};
					if (options?.onAccepted) {
						unknownSendProofsRef.current.push({
							sessionId: activeSessionId,
							text: trimmed,
							userMessagesBefore: userMessagesBeforeSend,
							fn: options.onAccepted,
						});
					}
					options?.onOutcomeUnknown?.();
					setOutcomeUnknown(true);
					setError(OUTCOME_UNKNOWN_MESSAGE);
					if (!shouldQueue) setStatus("running");
					return promptTaken;
				}
				if (optimisticQueuedPromptId) {
					setPromptsInQueue((prev) =>
						prev.filter((item) => item.id !== optimisticQueuedPromptId),
					);
				}
				markCloudOptimisticFailed();
				if (!failureOwnerCurrent()) {
					replySuperseded = true;
				} else {
					promptTaken = withdrawPrompt();
					setErrorState(errorMessage(err), activeSessionId);
				}
			} finally {
				if (acceptWaiter) {
					const waiter = acceptWaiter;
					acceptanceWaitersRef.current = acceptanceWaitersRef.current.filter(
						(w) => w !== waiter,
					);
				}
				if (!replySuperseded && failureOwnerCurrent()) {
					clearAbortFallbackTimeout();
				}
				if (!shouldQueue) {
					pendingDirectSendSessionIdsRef.current.delete(activeSessionId);
					// If a queued successor already started, these refs belong to it.
					if (
						!replySuperseded &&
						turnEpochRef.current === turnEpochAtDispatch
					) {
						activeAssistantMessageIdRef.current = null;
						setActiveAssistantMessageId(null);
						clearLiveToolRefs();
					}
				}
				finishPromptSubmission();
				if (
					activeSessionIdRef.current === activeSessionId &&
					((abortedReconcileEpoch !== undefined &&
						turnEpochRef.current === abortedReconcileEpoch) ||
						(turnEpochRef.current !== turnEpochAtDispatch &&
							turnEpochRef.current === turnSettledEpochRef.current))
				) {
					finalizeSettledTurn(activeSessionId);
				}
			}
			return promptTaken;
		},
		[
			addMessage,
			appendTurnFailureMessage,
			applyCanonicalHistory,
			applyCloudSnapshotMessages,
			applyPromptsInQueue,
			clearAbortFallbackTimeout,
			clearLiveToolRefs,
			config,
			finalizeSettledTurn,
			environmentId,
			hydratedHistorySessionId,
			isCloudSessionExpired,
			materializeToolMessagesFromResult,
			refreshSessionDiffSummary,
			reportSessionStartFailure,
			sessionId,
			setErrorState,
			startSession,
			status,
			postSession,
			setPromptsInQueue,
		],
	);

	const respondToolApproval = useCallback(
		async (requestId: string, approved: boolean): Promise<boolean> => {
			const activeSessionId = activeSessionIdRef.current;
			if (!activeSessionId) return false;
			try {
				await desktopClient.invoke("respond_tool_approval", {
					environmentId,
					sessionId: activeSessionId,
					requestId,
					approved,
					reason: approved
						? undefined
						: "Tool call rejected from desktop approval prompt",
				});
				setPendingToolApprovals((prev) =>
					prev.filter((item) => item.requestId !== requestId),
				);
				return true;
			} catch (error) {
				// Keep the approval card actionable and surface the failed remote ack
				// without marking the still-running agent session as failed.
				setError(errorMessage(error));
				return false;
			}
		},
		[environmentId],
	);

	const approveToolApproval = useCallback(
		(requestId: string) => respondToolApproval(requestId, true),
		[respondToolApproval],
	);

	const rejectToolApproval = useCallback(
		(requestId: string) => respondToolApproval(requestId, false),
		[respondToolApproval],
	);

	const answerAskQuestion = useCallback(
		async (requestId: string, answer: string) => {
			try {
				await desktopClient.invoke("respond_ask_question", {
					environmentId,
					requestId,
					answer,
				});
			} catch {
				// The question stays on screen so the answer can be sent again.
				throw new Error("Your answer was not sent. Check the connection and try again.");
			}
			setPendingAskQuestions((prev) =>
				prev.filter((item) => item.requestId !== requestId),
			);
		},
		[environmentId],
	);

	const restoreCheckpoint = useCallback(
		async (
			checkpointRunCount: number,
			mode: CheckpointRestoreMode = "both",
		) => {
			const activeSessionId = activeSessionIdRef.current;
			if (!activeSessionId) {
				throw new Error("No active session to restore");
			}
			if (BUSY_STATUSES.has(status)) {
				throw new Error("Wait for the current turn to finish before undoing");
			}

			if (mode === "files") {
				// Files only: the conversation stays as it is.
				setError(null);
				await postSession({
					action: "restore_checkpoint",
					sessionId: activeSessionId,
					checkpointRunCount,
					restoreMode: "files",
					config,
				});
				void refreshSessionDiffSummary(activeSessionId, { fromWorkspace: true });
				// Rogue Agent build 24: a files-only restore changes nothing in the
				// chat, so say plainly that it worked (Build 23 showed nothing).
				toast({
					title: "Files restored",
					description: FILES_RESTORED_TEXT,
				});
				return;
			}

			clearAbortFallbackTimeout();
			setError(null);
			setIsHydratingSession(false);
			activeAssistantMessageIdRef.current = null;
			setActiveAssistantMessageId(null);
			setPendingToolApprovals([]);
			setPendingAskQuestions([]);
			setPromptsInQueue([]);
			clearLiveToolRefs();

			const payload = (await postSession({
				action: "restore_checkpoint",
				sessionId: activeSessionId,
				checkpointRunCount,
				restoreMode: mode,
				config,
			})) as {
				sessionId?: string;
				messages?: unknown;
			};
			const nextSessionId =
				typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
			if (!nextSessionId) {
				throw new Error("Checkpoint restore did not return a new session id");
			}

			const nextMessages = Array.isArray(payload.messages)
				? (payload.messages as ChatMessage[])
				: await desktopClient.invoke<ChatMessage[]>("read_session_messages", {
						environmentId,
						sessionId: nextSessionId,
						maxMessages: MAX_MESSAGES,
					});

			setSessionId(nextSessionId);
			activeSessionIdRef.current = nextSessionId;
			setMessages(nextMessages);
			setRawTranscript("");
			setStatus(nextMessages.length > 0 ? "completed" : "idle");
			resetCounters();
			void refreshSessionDiffSummary(nextSessionId, {
				fromWorkspace: mode !== "chat",
			});
			void refreshPromptsInQueue(nextSessionId);
		},
		[
			clearAbortFallbackTimeout,
			clearLiveToolRefs,
			config,
			environmentId,
			postSession,
			refreshPromptsInQueue,
			refreshSessionDiffSummary,
			resetCounters,
			status,
			setPromptsInQueue,
		],
	);

	const compareCheckpoint = useCallback(
		async (checkpointRunCount: number): Promise<CheckpointCompare> => {
			const activeSessionId = activeSessionIdRef.current;
			if (!activeSessionId) throw new Error("No active session");
			return (await postSession({
				action: "compare_checkpoint",
				sessionId: activeSessionId,
				checkpointRunCount,
				config,
			})) as CheckpointCompare;
		},
		[config, postSession],
	);

	const readRestoreJournal = useCallback(async (): Promise<
		RestoreJournalEntry | null
	> => {
		const payload = (await postSession({
			action: "restore_journal",
			config,
		})) as { entry?: RestoreJournalEntry | null };
		return payload.entry ?? null;
	}, [config, postSession]);

	const undoRestore = useCallback(
		async (restoreId: string) => {
			await postSession({ action: "undo_restore", restoreId, config });
			const activeSessionId = activeSessionIdRef.current;
			if (activeSessionId)
				void refreshSessionDiffSummary(activeSessionId, { fromWorkspace: true });
			toast({
				title: "Restore undone",
				description: "Your files are back to how they were before the restore.",
			});
		},
		[config, postSession, refreshSessionDiffSummary],
	);

	const abort = useCallback(async () => {
		// Before anything else, so a send that is still starting sees it.
		cancelGenerationRef.current += 1;
		if (!sessionId) {
			if (activePromptSubmissionsRef.current > 0 || sessionStartPromiseRef.current) {
				abortedRef.current = true;
				setStatus("stopping");
			}
			return;
		}
		const fallbackStatus: ChatSessionStatus =
			status === "stopping" ? "running" : status;
		const statusRevisionAtAbort = authoritativeStatusRevisionRef.current;
		abortStatusRevisionRef.current = statusRevisionAtAbort;
		setError((current) =>
			current === STOP_NOT_CONFIRMED_MESSAGE || current === COULD_NOT_STOP_MESSAGE
				? null
				: current,
		);
		const stillCurrent = () =>
			activeSessionIdRef.current === sessionId &&
			authoritativeStatusRevisionRef.current === statusRevisionAtAbort;
		const giveUp = (message: string) => {
			abortedRef.current = false;
			clearAbortFallbackTimeout();
			if (stillCurrent()) {
				setStatus(fallbackStatus);
				setError(message);
			}
		};
		abortedRef.current = true;
		setStatus("stopping");
		clearAbortFallbackTimeout();
		// A timer never decides the task stopped. If nothing confirms it, say
		// so, let output flow again, and leave Stop pressable as the retry.
		abortFallbackTimeoutRef.current = setTimeout(() => {
			abortFallbackTimeoutRef.current = null;
			if (abortedRef.current && stillCurrent()) {
				giveUp(STOP_NOT_CONFIRMED_MESSAGE);
			}
		}, 2000);
		try {
			const response = await postSession({ action: "abort", sessionId });
			if (!response.ok) {
				giveUp(COULD_NOT_STOP_MESSAGE);
			}
		} catch {
			giveUp(COULD_NOT_STOP_MESSAGE);
		}
	}, [clearAbortFallbackTimeout, postSession, sessionId, status]);

	const proceedWhileRunning = useCallback(
		async (targetSessionId: string, toolCallId?: string) => {
			const normalizedSessionId = targetSessionId.trim();
			if (!normalizedSessionId) {
				throw new Error("No active session.");
			}
			const response = await desktopClient.invoke<{ detachedCount?: number }>(
				"proceed_while_running",
				{
					environmentId,
					sessionId: normalizedSessionId,
					...(toolCallId ? { toolCallId } : {}),
				},
			);
			if ((response.detachedCount ?? 0) < 1) {
				throw new Error("The command finished before it could be detached.");
			}
		},
		[environmentId],
	);

	const reset = useCallback(async () => {
		hydrationRequestIdRef.current += 1;
		resetGenerationRef.current += 1;
		outcomeUnknownRef.current = null;
		setOutcomeUnknown(false);
		const activeSessionId = sessionId;
		setSessionId(null);
		setStatus("idle");
		setIsHydratingSession(false);
		setIsCloudSessionExpired(false);
		abortedRef.current = false;
		clearAbortFallbackTimeout();
		discardPendingStream();
		setMessages([]);
		setRawTranscript("");
		setError(null);
		// A finish reason belongs to the session that produced it.
		setLastFinishReason(null);
		resetCounters();
		setConfig((prev) => {
			// Re-seed the composer from the remembered defaults (the same
			// source a freshly mounted thread uses) so a reset after viewing
			// a historical session does not retain that session's
			// provider/model for the next chat.
			const initial = getInitialChatConfig(environmentId);
			// A task worktree belongs to the thread that created it; the next
			// thread goes back to the remembered repo (and its branch).
			const leavingTaskWorktree = isTaskWorktreePath(
				prev.workspaceRoot || prev.cwd || "",
			);
			const switchingTarget = prev.executionTarget !== initial.executionTarget;
			return {
				...prev,
				sessionId: undefined,
				executionTarget: initial.executionTarget,
				repoUrl: undefined,
				branch: undefined,
				provider: initial.provider,
				model: initial.model,
				apiKey:
					prev.provider === initial.provider ? prev.apiKey : initial.apiKey,
				...(switchingTarget || leavingTaskWorktree
					? { workspaceRoot: initial.workspaceRoot, cwd: initial.cwd }
					: {}),
			};
		});
		activeSessionIdRef.current = null;
		sessionStartPromiseRef.current = null;
		outstandingOptimisticUserIdsRef.current.clear();
		rekeyedOptimisticIdByMessageIdRef.current = {};
		lastCoreErrorBySessionRef.current = {};
		cloudOptimisticStatesRef.current.clear();
		cloudTranscriptKnownRef.current = {};
		cloudTranscriptUserIdsRef.current = {};
		shownTurnFailureRef.current = null;
		activeAssistantMessageIdRef.current = null;
		setActiveAssistantMessageId(null);
		setActivityLabel(null);
		setHydratedHistorySessionId(null);
		setPendingToolApprovals([]);
		setPendingAskQuestions([]);
		setPromptsInQueue([]);
		clearLiveToolRefs();
		if (activeSessionId) {
			try {
				await postSession({ action: "reset", sessionId: activeSessionId });
			} catch {
				// Best-effort reset path.
			}
		}
	}, [
		sessionId,
		environmentId,
		clearAbortFallbackTimeout,
		discardPendingStream,
		postSession,
		resetCounters,
		clearLiveToolRefs,
		setPromptsInQueue,
	]);

	const hydrateSession = useCallback(
		async (session: SessionHistoryItem) => {
			if (
				(session.environmentId ?? LOCAL_WORKSPACE_ENVIRONMENT_ID) !==
				environmentId
			) {
				throw new Error(
					`Session ${session.sessionId} belongs to environment ${session.environmentId}, not ${environmentId}.`,
				);
			}
			const requestId = hydrationRequestIdRef.current + 1;
			const hydrationStartedAt = Date.now();
			hydrationRequestIdRef.current = requestId;
			if (outcomeUnknownRef.current?.sessionId !== session.sessionId) {
				outcomeUnknownRef.current = null;
				setOutcomeUnknown(false);
			}
			setIsCloudSessionExpired(
				session.origin === "cloud" && session.status === "expired",
			);
			setError(null);
			// The previous session's finish reason must not describe this one.
			setLastFinishReason(null);
			setStatus("starting");
			setIsHydratingSession(true);
			resetStreamDedupe(session.sessionId);
			abortedRef.current = false;
			clearAbortFallbackTimeout();
			setSessionId(session.sessionId);
			setConfig((prev) => ({
				...prev,
				environmentId,
				sessionId: session.sessionId,
				executionTarget: session.origin === "cloud" ? "cloud" : "local",
				repoUrl: session.origin === "cloud" ? session.repoUrl : undefined,
				branch:
					session.origin === "cloud"
						? getSessionMetadataGitBranch(session.metadata)
						: undefined,
				provider: session.provider || prev.provider,
				model: session.model || prev.model,
				workspaceRoot: session.workspaceRoot || prev.workspaceRoot,
				cwd: session.workspaceRoot || session.cwd || prev.cwd,
			}));
			activeSessionIdRef.current = session.sessionId;
			activeAssistantMessageIdRef.current = null;
			setActiveAssistantMessageId(null);
			setActivityLabel(null);
			// A freshly hydrated session has no local turn in flight; without
			// this the mount defaults (epoch 0, settled -1) read as an open
			// turn and keep the stale-stream fallback inert forever.
			turnSettledEpochRef.current = turnEpochRef.current;
			setHydratedHistorySessionId(session.sessionId);
			setPendingToolApprovals([]);
			setPendingAskQuestions([]);
			setPromptsInQueue([]);
			clearLiveToolRefs();
			discardPendingStream();

			const applyHydratedMessages = (
				msgs: ChatMessage[],
				sessionStatus: typeof session.status,
			) => {
				outstandingOptimisticUserIdsRef.current.clear();
				rekeyedOptimisticIdByMessageIdRef.current = {};
				lastCoreErrorBySessionRef.current = {};
				shownTurnFailureRef.current = null;
				if (session.origin === "cloud") {
					applyCloudSnapshotMessages({
						sessionId: session.sessionId,
						messages: msgs,
						preserveUnmatchedLive: true,
						preserveLiveRouting: sessionStatus === "running",
					});
				} else {
					const mergedMessages = mergeHydratedMessagesWithLive({
						hydrated: msgs,
						current: messagesRef.current,
						sessionId: session.sessionId,
						hydrationStartedAt,
					});
					// Hub attachment starts forwarding future events but does not replay the
					// tool.started event for a command already in flight. Rebuild its routing
					// key from canonical history before those future updates can arrive.
					const liveToolState = deriveLiveToolState(mergedMessages);
					liveToolMessageIdsRef.current = liveToolState.messageIds;
					liveToolInputsRef.current = liveToolState.inputs;
					setMessages(mergedMessages);
				}
				setRawTranscript("");
				resetCounters();
				setStatus(
					session.origin === "cloud"
						? (mapCloudRuntimeStatus(sessionStatus) ??
								inferHydratedChatStatus(sessionStatus, msgs))
						: inferHydratedChatStatus(sessionStatus, msgs),
				);
				void refreshSessionDiffSummary(session.sessionId);
			};

			try {
				const historyMessages = await desktopClient.invoke<ChatMessage[]>(
					"read_session_messages",
					{
						environmentId,
						sessionId: session.sessionId,
						maxMessages: MAX_MESSAGES,
					},
				);
				if (hydrationRequestIdRef.current !== requestId) return;
				if (historyMessages.length > 0) {
					void refreshPromptsInQueue(session.sessionId);
					applyHydratedMessages(historyMessages, session.status);
					setIsHydratingSession(false);
				}

				const attached = await desktopClient
					.invoke<{
						sessionId?: string;
						status?: string;
						provider?: string;
						model?: string;
						cwd?: string;
						workspaceRoot?: string;
						branch?: string;
						prompt?: string;
						environmentId?: string;
					}>("chat_session_command", {
						request: {
							action: "attach",
							sessionId: session.sessionId,
							config: {
								executionTarget: session.origin === "cloud" ? "cloud" : "local",
								repoUrl: session.repoUrl,
								environmentId,
								provider: session.provider,
								model: session.model,
								cwd: session.cwd,
								workspaceRoot: session.workspaceRoot,
							},
						},
					})
					.catch((err) => {
						if (hydrationRequestIdRef.current !== requestId) return undefined;
						if (historyMessages.length === 0) {
							throw err;
						}
						setError(errorMessage(err));
						return undefined;
					});
				if (hydrationRequestIdRef.current !== requestId) return;
				if (
					attached?.environmentId !== undefined &&
					attached.environmentId !== environmentId
				) {
					throw new Error(
						`Session ${session.sessionId} attached to environment ${attached.environmentId}, not ${environmentId}.`,
					);
				}
				setConfig((prev) => ({
					...prev,
					environmentId,
					sessionId: session.sessionId,
					executionTarget: session.origin === "cloud" ? "cloud" : "local",
					repoUrl: session.origin === "cloud" ? session.repoUrl : undefined,
					branch:
						attached?.branch ||
						(session.origin === "cloud"
							? getSessionMetadataGitBranch(session.metadata)
							: undefined),
					provider: attached?.provider || session.provider || prev.provider,
					model: attached?.model || session.model || prev.model,
					workspaceRoot:
						attached?.workspaceRoot ||
						session.workspaceRoot ||
						prev.workspaceRoot,
					cwd:
						attached?.cwd ||
						attached?.workspaceRoot ||
						session.workspaceRoot ||
						session.cwd ||
						prev.cwd,
				}));
				if (
					session.origin === "cloud" &&
					(attached?.status || session.status) === "expired"
				) {
					setIsCloudSessionExpired(true);
					setError(
						historyMessages.length > 0
							? "This cloud session has expired. Start a new cloud session to continue."
							: "This cloud session has expired and no archived history is available. Start a new cloud session to continue.",
					);
				}

				if (historyMessages.length > 0) {
					setStatus(
						session.origin === "cloud"
							? (mapCloudRuntimeStatus(attached?.status || session.status) ??
									inferHydratedChatStatus(
										(attached?.status ||
											session.status) as SessionHistoryStatus,
										historyMessages,
									))
							: inferHydratedChatStatus(
									(attached?.status || session.status) as SessionHistoryStatus,
									historyMessages,
								),
					);
					return;
				}

				const synthesized: ChatMessage[] = [];
				const initialPrompt =
					attached?.prompt?.trim() || session.prompt?.trim();
				if (initialPrompt) {
					synthesized.push({
						id: makeId("history_user"),
						sessionId: session.sessionId,
						role: "user",
						content: initialPrompt,
						createdAt: Date.now(),
					});
				}
				void refreshPromptsInQueue(session.sessionId);
				applyHydratedMessages(
					synthesized,
					(attached?.status || session.status) as SessionHistoryStatus,
				);
			} catch (err) {
				if (hydrationRequestIdRef.current !== requestId) return;
				const msg = errorMessage(err);
				setError(msg);
				setStatus("error");
				setMessages([makeErrorChatMessage(session.sessionId, msg)]);
			} finally {
				if (hydrationRequestIdRef.current === requestId) {
					setIsHydratingSession(false);
				}
			}
		},
		[
			applyCloudSnapshotMessages,
			clearAbortFallbackTimeout,
			clearLiveToolRefs,
			discardPendingStream,
			environmentId,
			refreshPromptsInQueue,
			refreshSessionDiffSummary,
			resetStreamDedupe,
			resetCounters,
			setPromptsInQueue,
		],
	);

	const forkSession = useCallback(
		async (options?: {
			beforeRunCount?: number;
		}): Promise<{
			newSessionId: string;
			forkedFromSessionId: string;
			messages: ChatMessage[];
		}> => {
			const activeSessionId = activeSessionIdRef.current;
			if (!activeSessionId) {
				throw new Error("No active session to fork.");
			}
			if (BUSY_STATUSES.has(status)) {
				throw new Error("Wait for the current turn to finish before forking.");
			}
			const payload = (await postSession({
				action: "fork",
				sessionId: activeSessionId,
				config,
				forkBeforeRunCount: options?.beforeRunCount,
			})) as {
				sessionId?: string;
				forkedFromSessionId?: string;
				messages?: unknown;
			};
			const newSessionId =
				typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
			if (!newSessionId) {
				throw new Error("Fork did not return a new session id.");
			}
			const forkedFromSessionId =
				typeof payload.forkedFromSessionId === "string"
					? payload.forkedFromSessionId
					: activeSessionId;
			const nextMessages = Array.isArray(payload.messages)
				? (payload.messages as ChatMessage[])
				: await desktopClient.invoke<ChatMessage[]>("read_session_messages", {
						environmentId,
						sessionId: newSessionId,
						maxMessages: MAX_MESSAGES,
					});
			return { newSessionId, forkedFromSessionId, messages: nextMessages };
		},
		[config, environmentId, postSession, status],
	);

	const steerPromptInQueue = useCallback(
		async (promptId?: string) => {
			const activeSessionId = activeSessionIdRef.current;
			if (isCloudSessionExpired || !activeSessionId) return;
			if (promptId === undefined) {
				// Enter targets the first server queue entry. The composer can
				// already be empty while its optimistic entry is still being sent.
				// Give new submissions a bounded chance to reach the server. A
				// lost acknowledgement must not block already queued prompts.
				let timer: ReturnType<typeof setTimeout> | undefined;
				try {
					await Promise.race([
						Promise.all(
							[...pendingQueueSubmissionsRef.current]
								.filter(([, sid]) => sid === activeSessionId)
								.map(([submission]) => submission),
						),
						new Promise<void>((resolve) => {
							timer = setTimeout(resolve, QUEUE_ACKNOWLEDGEMENT_WAIT_MS);
						}),
					]);
				} finally {
					clearTimeout(timer);
				}
				if (activeSessionIdRef.current !== activeSessionId) return;
			}
			if (
				(promptId !== undefined && !promptId.trim()) ||
				activeSessionIdRef.current !== activeSessionId
			)
				return;
			const epoch = turnEpochRef.current;
			const queueRevision = queueRevisionRef.current;
			const payload = await postSession({
				action: "steer_prompt",
				sessionId: activeSessionId,
				...(promptId === undefined ? {} : { promptId }),
			});
			// Steering can consume the prompt before this RPC returns. Its
			// snapshot must not overwrite any newer local or remote queue change.
			if (
				activeSessionIdRef.current === activeSessionId &&
				turnEpochRef.current === epoch &&
				queueRevisionRef.current === queueRevision
			) {
				setPromptsInQueue(
					Array.isArray(payload.promptsInQueue) ? payload.promptsInQueue : [],
				);
			}
		},
		[isCloudSessionExpired, postSession, setPromptsInQueue],
	);

	const updatePromptInQueue = useCallback(
		async (promptId: string, prompt: string) => {
			const activeSessionId = activeSessionIdRef.current;
			if (isCloudSessionExpired || !activeSessionId || !promptId.trim()) {
				return;
			}
			const epoch = turnEpochRef.current;
			const queueRevision = queueRevisionRef.current;
			const payload = await postSession({
				action: "update_pending_prompt",
				sessionId: activeSessionId,
				promptId,
				prompt,
			});
			if (
				activeSessionIdRef.current === activeSessionId &&
				turnEpochRef.current === epoch &&
				queueRevisionRef.current === queueRevision
			) {
				setPromptsInQueue(
					Array.isArray(payload.promptsInQueue) ? payload.promptsInQueue : [],
				);
			}
		},
		[isCloudSessionExpired, postSession, setPromptsInQueue],
	);

	const removePromptInQueue = useCallback(
		async (promptId: string): Promise<PromptInQueue | undefined> => {
			const activeSessionId = activeSessionIdRef.current;
			if (isCloudSessionExpired || !activeSessionId || !promptId.trim()) {
				return undefined;
			}
			const epoch = turnEpochRef.current;
			const queueRevision = queueRevisionRef.current;
			const payload = await postSession({
				action: "remove_pending_prompt",
				sessionId: activeSessionId,
				promptId,
			});
			if (
				activeSessionIdRef.current === activeSessionId &&
				turnEpochRef.current === epoch &&
				queueRevisionRef.current === queueRevision
			) {
				setPromptsInQueue(
					Array.isArray(payload.promptsInQueue) ? payload.promptsInQueue : [],
				);
			}
			return payload.prompt;
		},
		[isCloudSessionExpired, postSession, setPromptsInQueue],
	);

	const summary = useMemo(
		() => ({
			toolCalls,
			tokensIn,
			tokensOut,
			cacheReadTokens,
			totalCostUsd,
			estimatedCostUsd,
			additions: diffSummary.additions,
			deletions: diffSummary.deletions,
		}),
		[
			diffSummary.additions,
			diffSummary.deletions,
			tokensIn,
			tokensOut,
			cacheReadTokens,
			totalCostUsd,
			estimatedCostUsd,
			toolCalls,
		],
	);

	return {
		sessionId,
		status,
		isCloudSessionExpired,
		chatTransportState,
		chatTransportError,
		isHydratingSession,
		outcomeUnknown,
		activeAssistantMessageId,
		activityLabel,
		providerRetryCountdown,
		reasoningRunaway,
		config,
		messages,
		rawTranscript,
		error,
		lastFinishReason,
		providerSignals,
		summary,
		telemetry,
		fileDiffs,
		diffFromWorkspace,
		refreshDiffs: refreshActiveDiffs,
		promptsInQueue: isCloudSessionExpired ? [] : promptsInQueue,
		pendingToolApprovals,
		pendingAskQuestions,
		setConfig,
		setWorkspacePath,
		start,
		hydrateSession,
		sendPrompt,
		steerPromptInQueue,
		updatePromptInQueue,
		removePromptInQueue,
		approveToolApproval,
		rejectToolApproval,
		answerAskQuestion,
		restoreCheckpoint,
		compareCheckpoint,
		readRestoreJournal,
		undoRestore,
		forkSession,
		proceedWhileRunning,
		abort,
		stop: abort,
		reset,
	};
}
