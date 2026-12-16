"use client";

import { AgentAskQuestion } from "@cline/ui";
import {
	MessageScroller,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport,
} from "@cline/ui/components/message-scroller";
import { Loader2 } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentStatus } from "@/components/rogue-mascot/agent-status";
import { useCharacterLines } from "@/components/rogue-mascot/environment";
import { summarizeLatestTurn } from "@/components/rogue-mascot/latest-turn";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { JumpToLatest } from "./jump-to-latest";
import { toast } from "@/hooks/use-toast";
import { addGrant, grantKey, hasGrant } from "@/lib/approval-grants";
import { countMessagesAfter } from "@/lib/checkpoint-later-count";
import { setTrayPendingApprovals } from "@/lib/desktop-tray";
import type {
	ChatMessage,
	ChatMessageImage,
	ChatSessionStatus,
} from "@/lib/chat-schema";
import {
	type CheckpointCompare,
	type CheckpointDialogMode,
	type CheckpointRestoreMode,
	type RestoreJournalEntry,
	summarizeFromHere,
} from "@/lib/checkpoint-restore";
import type { ReasoningRunawayLive } from "@/lib/model-guard-notices";
import type { ProviderRetryCountdown } from "@/lib/provider-retry-notice";
import {
	countPendingMistakeLimitQuestions,
	deriveMascotState,
	isFailureBannerKind,
} from "@/lib/rogue-mascot-state";
import { formatRunError } from "@/lib/run-error";
import type { SessionImportTool } from "@/lib/session-import";
import {
	localDay,
	noteWorkspaceRun,
	type PacingState,
	quipAllowed,
	readPacing,
	recordQuip,
	updatePacing,
} from "@/lib/flavor-pacing";
import {
	type EarnedLine,
	earnedLineForToolCall,
	editsTestFile,
	FLAVORS,
	pickFlavorVariant,
	reportsFailure,
} from "@/lib/status-flavor";
import { stepLabelForTool } from "@/lib/step-status";
import { profileForOpenRouterModelId } from "@/lib/model-profiles";
import { routeNotesForBubbles } from "@/lib/route-notes";
import { formatTurnUsage, turnUsageTitle } from "@/lib/turn-usage";
import { RecoveredSteps } from "@/components/recovered-steps";
import { RunEndCard } from "@/components/run-end-card";
import { ROLL_BACK_EVENT } from "@/lib/run-events";
import { summarizeRunEnd } from "@/lib/run-end";
import { cn } from "@/lib/utils";
import { CheckpointRestoreDialog } from "./checkpoint-restore-dialog";
import { ImportedSessionNotice } from "./imported-session-notice";
import { STREAMING_TITLE_CLASS } from "./messages/constants";
import {
	buildPreviousTimestampMap,
	buildUserRunCountMap,
	collapseCompletedWork,
	countToolMessages,
	getThoughtDurationMilliseconds,
	groupChatMessages,
	isMachineryUserMessage,
	recoveredErrorIds,
	splitFailedWork,
	splitLiveRun,
} from "./messages/group-messages";
import { ChatImageLightbox } from "./messages/image-lightbox";
import { MessageBubble } from "./messages/message-bubble";
import {
	ToolApprovalPanel,
	type ToolApprovalRequestItem,
} from "./messages/tool-approval-panel";
import { ToolMessageBlock } from "./messages/tool-message-block";
import {
	buildToolPresentation,
	parseToolPayload,
} from "./messages/tool-summaries";
import { workStepNames } from "@/lib/work-names";
import { WorkBlock } from "./messages/work-block";
import { RunErrorText } from "./run-error-text";
import { TranscriptOutline } from "./transcript-outline";

type ChatMessagesProps = {
	sessionId: string | null;
	status: ChatSessionStatus;
	chatTransportState?:
		| "connecting"
		| "reconnecting"
		| "connected"
		| "unavailable";
	isSessionSwitching?: boolean;
	messages: ChatMessage[];
	error: string | null;
	/** Set when the session's history was imported from another coding agent. */
	importedFromTool?: SessionImportTool;
	/** Replaces "Thinking..." while the runtime reports a named pre-output step. */
	activityLabel?: string | null;
	/** A pending provider resend, for the run strip's live countdown. */
	providerRetryCountdown?: ProviderRetryCountdown | null;
	/** A request thinking with no output yet, for the run strip's count-up. */
	reasoningRunaway?: ReasoningRunawayLive | null;
	streamingMessageId?: string | null;
	pendingToolApprovals: ToolApprovalRequestItem[];
	pendingAskQuestions: AskQuestionRequestItem[];
	onApproveToolApproval: (requestId: string) => void | Promise<void>;
	onRejectToolApproval: (requestId: string) => void | Promise<void>;
	onAnswerAskQuestion: (
		requestId: string,
		answer: string,
	) => void | Promise<void>;
	onRestoreCheckpoint?: (
		runCount: number,
		mode?: CheckpointRestoreMode,
	) => void | Promise<void>;
	onCompareCheckpoint?: (runCount: number) => Promise<CheckpointCompare>;
	onReadRestoreJournal?: () => Promise<RestoreJournalEntry | null>;
	onUndoRestore?: (restoreId: string) => Promise<void>;
	/** Called with a digest after "Summarize from here" has cut the chat back. */
	onSummarized?: (digest: string) => void;
	onEditMessage?: (
		messageId: string,
		content: string,
		runCount: number,
	) => void | Promise<void>;
	onForkSession?: () => void | Promise<void>;
	startingLabel?: string;
	errorAction?: { label: string; onClick: () => void | Promise<void> };
	onProceedWhileRunning?: (
		sessionId: string,
		toolCallId?: string,
	) => void | Promise<void>;
	/** Opens the settings page that fixes a credential failure. */
	onFixCredentials?: (target: "account" | "models") => void;
	/** How the latest turn ended; drives the mascot (never "done" unless "completed"). */
	lastFinishReason?: string | null;
	/** Kind of the routing banner above the composer, if one is shown. */
	routingBannerKind?: string | null;
	/** The session was started by a schedule: no character lines at all. */
	isScheduledRun?: boolean;
	/** The run's workspace folder, for the first-run-in-a-workspace line. */
	workspaceKey?: string | null;
};

/** Done gets its line only after a clean run at least this long. */
const DONE_FLAVOR_MIN_RUN_MS = 120_000;
/** How long "Connection restored" stays up. */
const RESTORED_VISIBLE_MS = 6000;

// Parsed once per tool message object: does it edit a test file?
const testEditCache = new WeakMap<ChatMessage, boolean>();
function messageEditsTestFile(message: ChatMessage): boolean {
	const cached = testEditCache.get(message);
	if (cached !== undefined) return cached;
	const payload = parseToolPayload(message.content);
	const value = editsTestFile({
		toolName: message.meta?.toolName || payload?.toolName,
		input: payload?.input,
	});
	testEditCache.set(message, value);
	return value;
}

type AskQuestionRequestItem = {
	requestId: string;
	sessionId: string;
	createdAt: string;
	question: string;
	options: string[];
	context?: {
		agentId?: string;
		conversationId?: string;
		iteration?: number;
	};
};

function ChatMessagesImpl({
	sessionId,
	status,
	chatTransportState = "connecting",
	isSessionSwitching = false,
	messages,
	error,
	importedFromTool,
	activityLabel = null,
	providerRetryCountdown = null,
	reasoningRunaway = null,
	streamingMessageId = null,
	pendingToolApprovals,
	pendingAskQuestions,
	onApproveToolApproval,
	onRejectToolApproval,
	onAnswerAskQuestion,
	onRestoreCheckpoint,
	onCompareCheckpoint,
	onReadRestoreJournal,
	onUndoRestore,
	onSummarized,
	onEditMessage,
	onForkSession,
	startingLabel,
	errorAction,
	onProceedWhileRunning,
	onFixCredentials,
	lastFinishReason = null,
	routingBannerKind = null,
	isScheduledRun = false,
	workspaceKey = null,
}: ChatMessagesProps) {
	const hasMessages = messages.length > 0;
	// Scanned from the tail without copying: this component re-renders on
	// every stream flush, so a reversed array clone per render would churn
	// with transcript length.
	const { lastConversationMessage, lastErrorMessage } = useMemo(() => {
		let conversationMessage: ChatMessage | undefined;
		let errorMessage: ChatMessage | undefined;
		for (let index = messages.length - 1; index >= 0; index--) {
			const message = messages[index];
			if (!conversationMessage && message.role !== "status") {
				conversationMessage = message;
			}
			if (!errorMessage && message.role === "error") {
				errorMessage = message;
			}
			if (conversationMessage && errorMessage) {
				break;
			}
		}
		return {
			lastConversationMessage: conversationMessage,
			lastErrorMessage: errorMessage,
		};
	}, [messages]);
	const shouldShowErrorBanner =
		Boolean(error) &&
		(Boolean(errorAction) ||
			!lastErrorMessage ||
			formatRunError(
				lastErrorMessage.content,
				lastErrorMessage.meta?.providerId,
				lastErrorMessage.meta?.providerAuth,
			) !==
				formatRunError(
					error ?? "",
					lastErrorMessage.meta?.providerId,
					lastErrorMessage.meta?.providerAuth,
				));
	const lastToolInProgress = useMemo(
		() =>
			lastConversationMessage?.role === "tool" &&
			buildToolPresentation(lastConversationMessage).inProgress,
		[lastConversationMessage],
	);
	// The current run starts at the owner's latest real prompt.
	const runIndex = useMemo(
		() =>
			messages.findLastIndex(
				(message) =>
					message.role === "user" && !isMachineryUserMessage(message),
			),
		[messages],
	);
	const runStartedAt =
		runIndex >= 0 ? messages[runIndex].createdAt : Number.NaN;
	// S29: once the agent has edited a test file in this session, a passing
	// test run is not an alibi, so the quip is dropped (the fact stays).
	const testFilesEdited = useMemo(
		() =>
			messages.some(
				(message) => message.role === "tool" && messageEditsTestFile(message),
			),
		[messages],
	);
	const isRunActiveNow =
		status === "starting" || status === "running" || status === "stopping";
	// S24: only the first run ever seen in this workspace may say it is
	// mapping the codebase. Decided once per workspace per mount.
	const [workspaceFirstRun, setWorkspaceFirstRun] = useState<{
		workspace: string;
		runIndex: number;
		first: boolean;
	} | null>(null);
	useEffect(() => {
		if (!workspaceKey || !isRunActiveNow || runIndex < 0) return;
		if (workspaceFirstRun?.workspace === workspaceKey) return;
		setWorkspaceFirstRun({
			workspace: workspaceKey,
			runIndex,
			first: noteWorkspaceRun(workspaceKey),
		});
	}, [workspaceKey, isRunActiveNow, runIndex, workspaceFirstRun]);
	const firstRunInWorkspace =
		workspaceFirstRun !== null &&
		workspaceFirstRun.workspace === workspaceKey &&
		workspaceFirstRun.runIndex === runIndex &&
		workspaceFirstRun.first;
	// Plain step label for the tool that is running now, and the line its
	// call earned (lib/status-flavor.ts). Both only describe the last tool
	// call of the current run.
	const lastToolStep = useMemo(() => {
		if (lastConversationMessage?.role !== "tool") return null;
		let completedCalls = 0;
		for (const message of messages.slice(runIndex + 1)) {
			if (message.role !== "tool") continue;
			if (parseToolPayload(message.content)?.result != null) completedCalls++;
		}
		const payload = parseToolPayload(lastConversationMessage.content);
		const line: EarnedLine | null = earnedLineForToolCall(
			{
				toolName: lastConversationMessage.meta?.toolName || payload?.toolName,
				input: payload?.input,
				result: payload?.result,
				isError: payload?.isError,
			},
			{ testFilesEdited, firstRunInWorkspace },
		);
		return {
			label: stepLabelForTool(
				lastConversationMessage.meta?.toolName || payload?.toolName,
			),
			line,
			messageId: lastConversationMessage.id,
			completedCalls,
		};
	}, [
		messages,
		lastConversationMessage,
		runIndex,
		testFilesEdited,
		firstRunInWorkspace,
	]);
	const isAwaitingFirstOutput =
		status === "running" &&
		!streamingMessageId &&
		!lastToolInProgress &&
		pendingToolApprovals.length === 0 &&
		pendingAskQuestions.length === 0;
	const [showSwitchTransition, setShowSwitchTransition] = useState(false);
	const [toolApprovalActions, setToolApprovalActions] = useState<
		Record<string, "approving" | "rejecting">
	>({});
	const [toolApprovalErrors, setToolApprovalErrors] = useState<
		Record<string, string>
	>({});
	const [askQuestionActions, setAskQuestionActions] = useState<
		Record<string, string>
	>({});
	const [askQuestionErrors, setAskQuestionErrors] = useState<
		Record<string, string>
	>({});
	const [checkpointActions, setCheckpointActions] = useState<
		Record<string, "undoing">
	>({});
	const [checkpointErrors, setCheckpointErrors] = useState<
		Record<string, string>
	>({});
	const [checkpointConfirmation, setCheckpointConfirmation] = useState<{
		messageId: string;
		runCount: number;
	} | null>(null);
	// Messages a chat restore takes out of this chat: everything said after
	// the checkpoint's prompt. The prompt itself stays (measured live in
	// Build 23), so it is not counted.
	const checkpointLaterMessageCount = useMemo(() => {
		if (!checkpointConfirmation) return 0;
		return countMessagesAfter(messages, checkpointConfirmation.messageId);
	}, [checkpointConfirmation, messages]);
	const [editConfirmation, setEditConfirmation] = useState<{
		messageId: string;
		content: string;
		runCount: number;
	} | null>(null);
	const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
	const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
	const [editErrors, setEditErrors] = useState<Record<string, string>>({});
	const [forkingMessageId, setForkingMessageId] = useState<string | null>(null);
	const [forkErrors, setForkErrors] = useState<Record<string, string>>({});
	const [expandedImage, setExpandedImage] = useState<{
		sessionId: string | null;
		image: ChatMessageImage;
	} | null>(null);
	const sessionVersioningPending =
		editingMessageId !== null ||
		forkingMessageId !== null ||
		Object.values(checkpointActions).includes("undoing");
	const visibleExpandedImage =
		expandedImage?.sessionId === sessionId ? expandedImage.image : null;
	const showIdleDetails =
		!hasMessages && !isSessionSwitching && !showSwitchTransition;
	// The live run keeps rendering its rows while the session is active, and an
	// interrupted run (cancelled/failed/error) keeps them too — even when Stop
	// landed mid-answer and left partial trailing text — so the user can see
	// where it stopped. Only a run the agent finished folds into a summary row.
	const collapseTrailingRun = status === "completed" || status === "idle";
	const renderItems = useMemo(
		() =>
			collapseCompletedWork(groupChatMessages(messages), {
				collapseTrailingRun,
			}),
		[messages, collapseTrailingRun],
	);
	const routeNotes = useMemo(
		() =>
			routeNotesForBubbles(
				messages,
				renderItems.flatMap((item) =>
					item.type === "message" && item.message.role === "assistant"
						? [item.message.id]
						: [],
				),
				(id) => profileForOpenRouterModelId(id)?.displayName ?? id,
			),
		[messages, renderItems],
	);
	const recoveredErrors = useMemo(
		() => recoveredErrorIds(messages),
		[messages],
	);
	const runEnd = useMemo(
		() => summarizeRunEnd(messages, status),
		[messages, status],
	);
	const isRunActive =
		status === "starting" || status === "running" || status === "stopping";
	// Rogue Agent mascot: one mapping (lib/rogue-mascot-state.ts) from the real
	// session state already in hand here; no mascot-only state or timers.
	const latestTurn = useMemo(() => summarizeLatestTurn(messages), [messages]);
	const pendingApprovalCount = pendingToolApprovals.length;
	useEffect(() => {
		setTrayPendingApprovals(pendingApprovalCount);
		return () => setTrayPendingApprovals(0);
	}, [pendingApprovalCount]);
	const mascotState = deriveMascotState({
		status,
		isSessionSwitching,
		pendingToolApprovalCount: pendingToolApprovals.length,
		pendingMistakeLimitCount:
			countPendingMistakeLimitQuestions(pendingAskQuestions),
		lastFinishReason,
		error,
		latestTurnHasUnrecoveredError: latestTurn.hasUnrecoveredError,
		latestTurnHasAssistantResult: latestTurn.hasAssistantResult,
		lastMessageIsUserPrompt: latestTurn.lastMessageIsUserPrompt,
		isProvisioning: Boolean(startingLabel),
		routingBannerKind,
	});
	// Truthful working detail. While the SDK or the agent loop waits to
	// resend a failed provider request, the runtime says so live
	// (provider_retry_wait / provider_error_retry) and the chat session hook
	// puts that wait in activityLabel ("The AI service is busy. Retrying
	// (attempt 3 of 6)."), cleared when the resend goes through. The app's own
	// retry resend is named from the transcript below.
	const characterLines = useCharacterLines();
	const pacingSession = sessionId ?? "draft";
	// Quip decisions are made once per line (the decay roll included) and
	// cached, so a re-render can neither re-roll nor block a line that is
	// already on screen. Counters move only when AgentStatus reports the line
	// was really seen (lib/flavor-pacing.ts).
	const quipDecisions = useRef(new Map<string, boolean>());
	const committedQuips = useRef(new Set<string>());
	// A line with several wordings takes turns (FLAVOR_VARIANTS): the
	// least-seen wording is picked once per earned line and kept, so a
	// re-render, or the count that moves when the line is seen, never swaps
	// the wording on screen.
	const flavorVariants = useRef(new Map<string, { id: string; quip: string }>());
	const resolveVariant = (tag: string, key: EarnedLine["key"]) => {
		const cached = flavorVariants.current.get(tag);
		if (cached) return cached;
		const picked = pickFlavorVariant(key, readPacing().views);
		flavorVariants.current.set(tag, picked);
		return picked;
	};
	const decideQuip = (
		tag: string,
		id: string,
		warmup: { runStartedAt: number; completedCalls: number } | null,
		extra?: () => boolean,
	): boolean => {
		const cached = quipDecisions.current.get(tag);
		if (cached !== undefined) return cached;
		const now = Date.now();
		const allowed =
			(extra ? extra() : true) &&
			quipAllowed(readPacing(now), {
				sessionId: pacingSession,
				id,
				now,
				scheduled: isScheduledRun,
				warmup,
			});
		quipDecisions.current.set(tag, allowed);
		return allowed;
	};
	// Lines may only show while the strip is plain Working with nothing truer
	// to say: no starting label, no runtime activity label, no app resend.
	const workingLinesOpen =
		characterLines &&
		mascotState === "working" &&
		status === "running" &&
		!startingLabel &&
		!activityLabel &&
		!latestTurn.isAwaitingRetryResend;
	// Quips are also cut in scheduled runs and while a spend, failure or
	// stall banner is up.
	const quipsOpen = !isScheduledRun && !isFailureBannerKind(routingBannerKind);
	// "Connection restored" (S33-01): a provider retry was pending in this run
	// and real output then streamed. At most once per run, once per day, for
	// a few seconds, never over any other runtime detail.
	const retryPendingRun = useRef<number | null>(null);
	const [restoredRun, setRestoredRun] = useState<number | null>(null);
	useEffect(() => {
		if (
			status === "running" &&
			((activityLabel && /retry/i.test(activityLabel)) ||
				latestTurn.isAwaitingRetryResend)
		) {
			retryPendingRun.current = runIndex;
		}
	}, [activityLabel, latestTurn.isAwaitingRetryResend, status, runIndex]);
	useEffect(() => {
		if (
			streamingMessageId &&
			status === "running" &&
			retryPendingRun.current === runIndex
		) {
			retryPendingRun.current = null;
			setRestoredRun(runIndex);
		}
	}, [streamingMessageId, status, runIndex]);
	useEffect(() => {
		if (restoredRun === null) return;
		const timer = window.setTimeout(
			() => setRestoredRun(null),
			RESTORED_VISIBLE_MS,
		);
		return () => window.clearTimeout(timer);
	}, [restoredRun]);
	const restoredTag = `${pacingSession}:restored:${runIndex}`;
	const restoredLine: EarnedLine | null =
		workingLinesOpen &&
		quipsOpen &&
		restoredRun === runIndex &&
		decideQuip(
			restoredTag,
			FLAVORS.restored.id,
			null,
			() => readPacing().restoredDay !== localDay(Date.now()),
		)
			? {
					key: "restored",
					id: FLAVORS.restored.id,
					factual: FLAVORS.restored.factual,
					quip: FLAVORS.restored.quip,
					phase: "result",
				}
			: null;
	// The tool line: an inspection only while its call runs, a result only
	// after it ended, and nothing once output streams.
	const stepLine = lastToolStep?.line ?? null;
	const toolLine: EarnedLine | null =
		workingLinesOpen &&
		!streamingMessageId &&
		stepLine &&
		(stepLine.phase === "inspection" ? lastToolInProgress : !lastToolInProgress)
			? stepLine
			: null;
	const toolTag =
		toolLine && lastToolStep
			? `${pacingSession}:${lastToolStep.messageId}:${toolLine.key}:${toolLine.phase}`
			: null;
	const toolVariant =
		toolLine?.quip && toolTag ? resolveVariant(toolTag, toolLine.key) : null;
	const toolQuip =
		toolVariant &&
		toolTag &&
		quipsOpen &&
		decideQuip(toolTag, toolVariant.id, {
			runStartedAt,
			completedCalls: lastToolStep?.completedCalls ?? 0,
		})
			? toolVariant.quip
			: null;
	// Done (S09-04): only after a clean run (finished, no tool error, not
	// stopped, not ended by spend or the provider) of at least two minutes.
	const doneEligible = useMemo(() => {
		if (mascotState !== "done" || runIndex < 0) return false;
		const run = messages.slice(runIndex + 1);
		const last = run.at(-1);
		if (
			!last ||
			last.createdAt - messages[runIndex].createdAt < DONE_FLAVOR_MIN_RUN_MS
		) {
			return false;
		}
		return run.every((message) => {
			if (message.role === "error") return false;
			if (message.role !== "tool") return true;
			const payload = parseToolPayload(message.content);
			return !payload?.isError && !reportsFailure(payload?.result);
		});
	}, [mascotState, messages, runIndex]);
	const doneTag = `${pacingSession}:done:${runIndex}`;
	const doneQuip =
		characterLines &&
		quipsOpen &&
		doneEligible &&
		decideQuip(doneTag, FLAVORS.done.id, null)
			? FLAVORS.done.quip
			: null;
	const shownQuip: { tag: string; id: string; text: string } | null =
		restoredLine
			? { tag: restoredTag, id: restoredLine.id, text: FLAVORS.restored.quip }
			: toolQuip && toolTag && toolVariant
				? { tag: toolTag, id: toolVariant.id, text: toolQuip }
				: doneQuip
					? { tag: doneTag, id: FLAVORS.done.id, text: doneQuip }
					: null;
	const shownQuipRef = useRef(shownQuip);
	shownQuipRef.current = shownQuip;
	const handleFlavorExposed = useCallback(() => {
		const shown = shownQuipRef.current;
		if (!shown || committedQuips.current.has(shown.tag)) return;
		committedQuips.current.add(shown.tag);
		const now = Date.now();
		updatePacing((state: PacingState) => {
			const next = recordQuip(state, {
				sessionId: pacingSession,
				id: shown.id,
				now,
			});
			return shown.id === FLAVORS.restored.id
				? { ...next, restoredDay: localDay(now) }
				: next;
		}, now);
	}, [pacingSession]);
	const mascotWorkingDetail =
		status === "stopping"
			? "Stopping"
			: (startingLabel ??
				activityLabel ??
				(restoredLine
					? restoredLine.factual
					: toolLine
						? toolLine.factual
						: lastToolInProgress
							? (lastToolStep?.label ?? "Working on it")
							: streamingMessageId
								? "Writing the answer"
								: latestTurn.isAwaitingRetryResend
									? "Retrying after a temporary provider error"
									: "Thinking"));
	// The strip counts the resend wait down only while that wait is what it
	// says; any later label, Stopping, or a clear hides the countdown.
	const liveRetryCountdown =
		providerRetryCountdown &&
		status !== "stopping" &&
		!startingLabel &&
		activityLabel === providerRetryCountdown.label
			? providerRetryCountdown
			: null;
	// Same rule for the "still thinking" count-up (build 19).
	const liveReasoningRunaway =
		reasoningRunaway &&
		!liveRetryCountdown &&
		status !== "stopping" &&
		!startingLabel &&
		activityLabel === reasoningRunaway.label
			? reasoningRunaway
			: null;
	// "I have a result" is the Done card's job; the mascot card would repeat it.
	const showAgentStatus =
		!showIdleDetails &&
		!showSwitchTransition &&
		mascotState !== "idle" &&
		mascotState !== "done" &&
		// The Progress pane says what is happening; the card said "Writing the
		// answer" for minutes while the real work was elsewhere. Live news the
		// pane cannot show (retries, reconnects, stopping, early Thinking) keeps
		// its strip.
		// Wave 8: the joke line never shows mid-run (flavor is null below).
		!(
			mascotState === "working" &&
			status !== "stopping" &&
			!startingLabel &&
			!activityLabel &&
			!restoredLine &&
			!toolLine &&
			(lastToolInProgress || streamingMessageId)
		);
	// The run strip already says what the activity row would ("Thinking",
	// the starting label or the runtime's activity label, also while
	// listening), so the row is hidden while the strip shows either state.
	const agentStatusCoversActivity =
		showAgentStatus && (mascotState === "listening" || mascotState === "working");
	const lastUserItemIndex = renderItems.findLastIndex(
		(item) =>
			item.type === "message" &&
			item.message.role === "user" &&
			!isMachineryUserMessage(item.message),
	);
	// Mid-run the thinking indicator's replacement (the next tool or thinking
	// row) joins the tight run group, so the indicator must sit at that same
	// tight offset; only at the start of a run, directly under the user
	// message, does the response block open at the normal transcript gap.
	const lastRenderItem = renderItems.at(-1);
	const indicatorFollowsWorkingRows =
		lastRenderItem !== undefined &&
		(lastRenderItem.type === "tools" ||
			lastRenderItem.type === "run" ||
			(lastRenderItem.type === "message" &&
				lastRenderItem.message.role === "assistant"));
	// Built once per pendingAskQuestions change instead of per render: the
	// list re-renders on every stream flush and these rows carry JSX.
	const askQuestionItems = useMemo(
		() =>
			pendingAskQuestions.map((item) => ({
				id: item.requestId,
				options: item.options,
				question: item.question,
			})),
		[pendingAskQuestions],
	);
	const previousTimestampByMessage = useMemo(
		() => buildPreviousTimestampMap(messages),
		[messages],
	);
	const userRunCountByMessage = useMemo(
		() => buildUserRunCountMap(messages),
		[messages],
	);

	useEffect(() => {
		void sessionId;
		setCheckpointConfirmation(null);
		setEditConfirmation(null);
	}, [sessionId]);

	useEffect(() => {
		if (!visibleExpandedImage) {
			return;
		}
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setExpandedImage(null);
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [visibleExpandedImage]);

	useEffect(() => {
		if (!isSessionSwitching) {
			setShowSwitchTransition((prev) => (prev ? false : prev));
			return;
		}
		const timer = window.setTimeout(() => {
			setShowSwitchTransition((prev) => (prev ? prev : true));
		}, 180);
		return () => {
			window.clearTimeout(timer);
		};
	}, [isSessionSwitching]);

	useEffect(() => {
		const activeRequestIds = new Set(
			pendingToolApprovals.map((item) => item.requestId),
		);
		setToolApprovalActions((prev) => pruneRequestMap(prev, activeRequestIds));
		setToolApprovalErrors((prev) => pruneRequestMap(prev, activeRequestIds));
	}, [pendingToolApprovals]);

	useEffect(() => {
		const activeRequestIds = new Set(
			pendingAskQuestions.map((item) => item.requestId),
		);
		setAskQuestionActions((prev) => pruneRequestMap(prev, activeRequestIds));
		setAskQuestionErrors((prev) => pruneRequestMap(prev, activeRequestIds));
	}, [pendingAskQuestions]);

	// A step the owner said "don't ask again" for approves itself. Risky steps never get a key.
	const autoApproved = useRef<Set<string>>(new Set());
	const autoApproveFailed = useRef<Set<string>>(new Set());
	const [, bumpAutoFailed] = useState(0);
	useEffect(() => {
		for (const item of pendingToolApprovals) {
			if (autoApproved.current.has(item.requestId)) continue;
			const key = grantKey(item.toolName, item.input);
			if (key && hasGrant(item.sessionId, key)) {
				autoApproved.current.add(item.requestId);
				// If it fails, show the card so the owner can decide by hand.
				void Promise.resolve(onApproveToolApproval(item.requestId)).catch(() => {
					autoApproveFailed.current.add(item.requestId);
					bumpAutoFailed((n) => n + 1);
				});
			}
		}
	}, [pendingToolApprovals, onApproveToolApproval]);

	// Cards that will approve themselves are not drawn, so they do not flash on screen.
	const visibleToolApprovals = pendingToolApprovals.filter((item) => {
		const key = grantKey(item.toolName, item.input);
		return autoApproveFailed.current.has(item.requestId) || !(key && hasGrant(item.sessionId, key));
	});

	const handleToolApprovalDecision = useCallback(
		async (
			requestId: string,
			action: "approving" | "rejecting",
			fn: (requestId: string) => void | Promise<void>,
		) => {
			setToolApprovalActions((prev) => ({ ...prev, [requestId]: action }));
			setToolApprovalErrors((prev) => {
				if (!prev[requestId]) {
					return prev;
				}
				const next = { ...prev };
				delete next[requestId];
				return next;
			});
			try {
				await Promise.resolve(fn(requestId));
			} catch (err) {
				const message =
					err instanceof Error ? err.message : "Could not submit decision.";
				setToolApprovalErrors((prev) => ({ ...prev, [requestId]: message }));
			} finally {
				setToolApprovalActions((prev) => {
					if (!prev[requestId]) {
						return prev;
					}
					const next = { ...prev };
					delete next[requestId];
					return next;
				});
			}
		},
		[],
	);

	const handleAskQuestionAnswer = useCallback(
		async (requestId: string, answer: string) => {
			setAskQuestionActions((prev) => ({ ...prev, [requestId]: answer }));
			setAskQuestionErrors((prev) => {
				if (!prev[requestId]) return prev;
				const next = { ...prev };
				delete next[requestId];
				return next;
			});
			try {
				await Promise.resolve(onAnswerAskQuestion(requestId, answer));
			} catch (err) {
				const message =
					err instanceof Error ? err.message : "Could not submit answer.";
				setAskQuestionErrors((prev) => ({ ...prev, [requestId]: message }));
			} finally {
				setAskQuestionActions((prev) => {
					if (!prev[requestId]) return prev;
					const next = { ...prev };
					delete next[requestId];
					return next;
				});
			}
		},
		[onAnswerAskQuestion],
	);

	const copyMessageTimerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (copyMessageTimerRef.current !== null) {
				window.clearTimeout(copyMessageTimerRef.current);
				copyMessageTimerRef.current = null;
			}
		};
	}, []);

	const handleCopyMessage = useCallback(
		async (messageId: string, text: string) => {
			try {
				await navigator.clipboard.writeText(text);
				setCopiedMessageId(messageId);
				if (copyMessageTimerRef.current !== null) {
					window.clearTimeout(copyMessageTimerRef.current);
				}
				copyMessageTimerRef.current = window.setTimeout(() => {
					setCopiedMessageId((current) =>
						current === messageId ? null : current,
					);
					copyMessageTimerRef.current = null;
				}, 1600);
			} catch {
				toast({
					variant: "destructive",
					title: "Copy failed",
					description: "The message could not be copied to the clipboard.",
				});
			}
		},
		[],
	);

	const handleRestoreCheckpoint = useCallback(
		async (
			messageId: string,
			runCount: number,
			mode: CheckpointRestoreMode = "both",
		) => {
			if (!onRestoreCheckpoint) {
				return false;
			}
			setCheckpointActions((prev) => ({ ...prev, [messageId]: "undoing" }));
			setCheckpointErrors((prev) => {
				if (!prev[messageId]) {
					return prev;
				}
				const next = { ...prev };
				delete next[messageId];
				return next;
			});
			try {
				await Promise.resolve(onRestoreCheckpoint(runCount, mode));
				return true;
			} catch (err) {
				const message =
					err instanceof Error ? err.message : "Could not restore checkpoint.";
				setCheckpointErrors((prev) => ({ ...prev, [messageId]: message }));
				return false;
			} finally {
				setCheckpointActions((prev) => {
					if (!prev[messageId]) {
						return prev;
					}
					const next = { ...prev };
					delete next[messageId];
					return next;
				});
			}
		},
		[onRestoreCheckpoint],
	);

	const handleEditMessage = useCallback(
		async (messageId: string, content: string, runCount: number) => {
			if (!onEditMessage) {
				return;
			}
			setEditingMessageId(messageId);
			setEditErrors((prev) => {
				if (!prev[messageId]) {
					return prev;
				}
				const next = { ...prev };
				delete next[messageId];
				return next;
			});
			try {
				await Promise.resolve(onEditMessage(messageId, content, runCount));
			} catch (err) {
				const message =
					err instanceof Error
						? err.message
						: "Could not restart from this message.";
				setEditErrors((prev) => ({ ...prev, [messageId]: message }));
			} finally {
				setEditingMessageId((current) =>
					current === messageId ? null : current,
				);
			}
		},
		[onEditMessage],
	);
	const requestEditMessage = useCallback(
		(messageId: string, content: string, runCount: number) => {
			setEditConfirmation({ messageId, content, runCount });
		},
		[],
	);
	// Stable identity so memoized MessageBubbles skip re-rendering on stream
	// flushes; an inline lambda here would invalidate every bubble per flush.
	const requestRestoreCheckpoint = useCallback(
		(messageId: string, runCount: number) => {
			setCheckpointConfirmation({ messageId, runCount });
		},
		[],
	);

	// The pane's "What it made" card asks for a roll back by run id.
	useEffect(() => {
		if (!onRestoreCheckpoint) return;
		const handler = (event: Event) => {
			const runId = (event as CustomEvent<{ runId: string }>).detail?.runId;
			const prompt = messages.find((m) => m.id === runId);
			const runCount = prompt ? userRunCountByMessage.get(prompt) : undefined;
			if (runId && runCount !== undefined) requestRestoreCheckpoint(runId, runCount);
		};
		window.addEventListener(ROLL_BACK_EVENT, handler);
		return () => window.removeEventListener(ROLL_BACK_EVENT, handler);
	}, [messages, onRestoreCheckpoint, requestRestoreCheckpoint, userRunCountByMessage]);

	const handleExpandImage = useCallback(
		(image: ChatMessageImage) => {
			setExpandedImage({ sessionId, image });
		},
		[sessionId],
	);

	const getReasoningProps = useCallback(
		(reasoningMessages: ChatMessage[]) => {
			const firstReasoningMessage = reasoningMessages[0];
			const lastReasoningMessage = reasoningMessages.at(-1);
			return {
				reasoningContent: reasoningMessages
					.map((reasoningMessage) => reasoningMessage.reasoning?.trim())
					.filter((content): content is string => Boolean(content))
					.join("\n\n"),
				reasoningRedacted: reasoningMessages.some(
					(reasoningMessage) => reasoningMessage.reasoningRedacted === true,
				),
				thoughtDurationMilliseconds:
					firstReasoningMessage && lastReasoningMessage
						? getThoughtDurationMilliseconds(
								previousTimestampByMessage.get(firstReasoningMessage),
								lastReasoningMessage.createdAt,
							)
						: undefined,
			};
		},
		[previousTimestampByMessage],
	);

	const handleForkSession = useCallback(
		async (messageId: string) => {
			if (!onForkSession) {
				return;
			}
			setForkingMessageId(messageId);
			setForkErrors((prev) => {
				if (!prev[messageId]) {
					return prev;
				}
				const next = { ...prev };
				delete next[messageId];
				return next;
			});
			try {
				await Promise.resolve(onForkSession());
			} catch (err) {
				const message =
					err instanceof Error ? err.message : "Could not fork session.";
				setForkErrors((prev) => ({ ...prev, [messageId]: message }));
			} finally {
				setForkingMessageId((current) =>
					current === messageId ? null : current,
				);
			}
		},
		[onForkSession],
	);

	return (
		<MessageScrollerProvider
			key={sessionId ?? "new-chat"}
			autoScroll
			defaultScrollPosition="end"
			scrollMargin={24}
		>
			<MessageScroller className="isolate h-full min-h-0 min-w-0">
				<MessageScrollerViewport
					aria-label="Agent conversation"
					className="h-full min-h-0 min-w-0"
				>
					<MessageScrollerContent
						className={cn(
							"mx-auto w-full min-w-0 max-w-[calc(var(--breakpoint-lg)+3rem)] gap-4",
							showIdleDetails ? "p-0" : "pt-6 pb-16 pl-12 pr-6",
						)}
					>
						{showIdleDetails ? null : (
							<>
								{importedFromTool ? (
									<MessageScrollerItem messageId="imported-session">
										<ImportedSessionNotice tool={importedFromTool} />
									</MessageScrollerItem>
								) : null}
								{renderItems.map((item, itemIndex) => {
									// Working rows — live (`run`) or folded (`work`) — render
									// through one child renderer so a row keeps its exact look
									// and position when the run collapses. Those rows keep
									// copy/expand but drop the session-versioning actions
									// (edit, restore, fork), which belong to top-level
									// transcript rows.
									const renderWorkingRow = (child: typeof item, fixOnlyId?: string) => {
										if (child.type === "tools") {
											return (
												<ToolMessageBlock
													isRunActive={
														isRunActive && itemIndex > lastUserItemIndex
													}
													fixOnlyId={fixOnlyId}
													key={`tools_${child.messages[0]?.id ?? "empty"}`}
													messages={child.messages}
													onExpandImage={handleExpandImage}
													onProceedWhileRunning={onProceedWhileRunning}
												/>
											);
										}
										if (child.type !== "message") {
											return null;
										}
										return (
											<MessageBubble
												agentRole={child.agentRole}
												isLastAssistantMessage={
													child.message.role === "assistant" &&
													lastConversationMessage === child.message
												}
												isStreaming={streamingMessageId === child.message.id}
												key={child.message.id}
												message={child.message}
												recoveredError={recoveredErrors.has(child.message.id)}
												onCopyMessage={handleCopyMessage}
												onExpandImage={handleExpandImage}
												wasCopied={copiedMessageId === child.message.id}
												{...getReasoningProps(child.reasoningMessages)}
											/>
										);
									};
									// A live run shows only its newest steps; older ones fold
									// under "N earlier steps" (1.0.1). It keeps the same item
									// key and block as the finished "Worked for" row, so the
									// run ending does not rebuild anything.
									if (
										(item.type === "run" || item.type === "tools") &&
										isRunActive &&
										itemIndex > lastUserItemIndex
									) {
										const liveItems =
											item.type === "run" ? item.items : [item];
										const liveId =
											item.type === "run"
												? item.id
												: (item.messages[0]?.id ?? "run");
										const live = splitLiveRun(liveItems);
										if (live.earlierStepCount > 0) {
											return (
												<MessageScrollerItem
													className="flex flex-col gap-1"
													key={`work_${liveId}`}
													messageId={`work_${liveId}`}
												>
													<WorkBlock
														key={`work_${liveId}`}
														label={`${live.earlierStepCount} earlier ${live.earlierStepCount === 1 ? "step" : "steps"}`}
														toolCallCount={live.earlierStepCount}
													>
														{live.earlier.map((row) => renderWorkingRow(row))}
													</WorkBlock>
													{live.shown.length > 0
														? renderWorkingRow(
																{ type: "tools", messages: live.shown },
																live.shown.at(-1)?.id,
															)
														: null}
													<RecoveredSteps messages={live.recovered} />
													<RecoveredSteps kind="continued" messages={live.continued} />
													{live.failed.length > 0
														? renderWorkingRow(
																{ type: "tools", messages: live.failed },
																live.failed.at(-1)?.id,
															)
														: null}
													{live.recent.map((row) => renderWorkingRow(row))}
												</MessageScrollerItem>
											);
										}
									}
									if (item.type === "tools") {
										return (
											<MessageScrollerItem
												key={`tools_${item.messages[0]?.id ?? "empty"}`}
												messageId={`tools_${item.messages[0]?.id ?? "empty"}`}
											>
												{renderWorkingRow(item)}
											</MessageScrollerItem>
										);
									}
									if (item.type === "run") {
										return (
											<MessageScrollerItem
												className="flex flex-col gap-1"
												messageId={`work_${item.id}`}
												key={`work_${item.id}`}
											>
												{item.items.map((row) => renderWorkingRow(row))}
											</MessageScrollerItem>
										);
									}
									if (item.type === "work") {
										// Successful steps fold into the block; failures and
										// declined actions stay visible beside it.
										const workSplit = splitFailedWork(item.items);
										return (
											<MessageScrollerItem
												className="flex flex-col gap-1"
												key={`work_${item.id}`}
												messageId={`work_${item.id}`}
											>
												<WorkBlock
													durationMilliseconds={item.durationMilliseconds}
													key={`work_${item.id}`}
													stepNames={workStepNames(
														workSplit.routine.flatMap((r) => (r.type === "tools" ? r.messages : [])),
													)}
													toolCallCount={countToolMessages(workSplit.routine)}
													usageLabel={formatTurnUsage(item.usage)}
													usageTitle={turnUsageTitle(item.usage)}
												>
													{workSplit.routine.map((row) => renderWorkingRow(row))}
												</WorkBlock>
												{workSplit.shown.length > 0
													? renderWorkingRow(
															{ type: "tools", messages: workSplit.shown },
															workSplit.shown.at(-1)?.id,
														)
													: null}
												<RecoveredSteps messages={workSplit.recovered} />
												<RecoveredSteps kind="continued" messages={workSplit.continued} />
												{workSplit.failed.length > 0
													? renderWorkingRow(
															{
																type: "tools",
																messages: workSplit.failed,
															},
															workSplit.failed.at(-1)?.id,
														)
													: null}
											</MessageScrollerItem>
										);
									}
									const { agentRole, message, reasoningMessages } = item;
									// An answer directly under its run's working rows belongs
									// to them — pull it closer than the full transcript gap.
									const previousItem = renderItems[itemIndex - 1];
									const followsWorkingRows =
										message.role === "assistant" &&
										previousItem !== undefined &&
										previousItem.type !== "message";
									return (
										<MessageScrollerItem
											key={message.id}
											messageId={message.id}
											scrollAnchor={
												message.role === "user" &&
												!isMachineryUserMessage(message)
											}
										>
											<MessageBubble
												agentRole={agentRole}
												followsWorkingRows={followsWorkingRows}
												isLastAssistantMessage={
													message.role === "assistant" &&
													lastConversationMessage === message
												}
												isFinalAnswer={
													message.role === "assistant" &&
													lastConversationMessage === message &&
													status !== "starting" &&
													status !== "running" &&
													status !== "stopping"
												}
												isStreaming={streamingMessageId === message.id}
												key={message.id}
												message={message}
												recoveredError={recoveredErrors.has(message.id)}
												routeNote={routeNotes.get(message.id)}
												runCount={userRunCountByMessage.get(message)}
												onExpandImage={handleExpandImage}
												onCopyMessage={handleCopyMessage}
												onEditMessage={
													onEditMessage ? requestEditMessage : undefined
												}
												editDisabled={
													!onEditMessage ||
													status === "starting" ||
													status === "running" ||
													status === "stopping" ||
													isSessionSwitching ||
													sessionVersioningPending
												}
												editError={editErrors[message.id]}
												editPending={editingMessageId === message.id}
												onRestoreCheckpoint={
													onRestoreCheckpoint
														? requestRestoreCheckpoint
														: undefined
												}
												restoreDisabled={
													!onRestoreCheckpoint ||
													status === "starting" ||
													status === "running" ||
													status === "stopping" ||
													isSessionSwitching ||
													sessionVersioningPending
												}
												restoreError={checkpointErrors[message.id]}
												restorePending={
													checkpointActions[message.id] === "undoing"
												}
												wasCopied={copiedMessageId === message.id}
												onForkSession={
													onForkSession ? handleForkSession : undefined
												}
												forkDisabled={
													status === "starting" ||
													status === "running" ||
													status === "stopping" ||
													isSessionSwitching ||
													sessionVersioningPending
												}
												forkPending={forkingMessageId === message.id}
												forkError={forkErrors[message.id]}
												onFixCredentials={onFixCredentials}
												{...getReasoningProps(reasoningMessages)}
											/>
										</MessageScrollerItem>
									);
								})}
								{/* Lives inside the transcript column and mirrors a
								    reasoning/tool trigger's geometry exactly (icon slot,
								    min-height, padding), so the first real row replaces it
								    in place with no jump. */}
								{runEnd && pendingToolApprovals.length === 0 ? (
									<MessageScrollerItem className="relative z-0 pt-2" messageId={`run-end_${runEnd.runId}`}>
										<RunEndCard
											summary={runEnd}
										/>
									</MessageScrollerItem>
								) : null}
								{(status === "starting" || isAwaitingFirstOutput) &&
								!isSessionSwitching &&
								!agentStatusCoversActivity ? (
									<MessageScrollerItem
										messageId="activity"
										className={cn(
											"flex min-h-7 items-center gap-2 py-1 text-sm font-medium text-muted-foreground",
											indicatorFollowsWorkingRows && "-mt-3",
										)}
									>
										<Loader2 className="size-4 animate-spin" />
										<span className={STREAMING_TITLE_CLASS}>
											{startingLabel ?? activityLabel ?? "Thinking..."}
										</span>
									</MessageScrollerItem>
								) : null}
								{visibleToolApprovals.length > 0 ? (
									<MessageScrollerItem messageId="tool-approvals">
										<ToolApprovalPanel
											items={visibleToolApprovals}
											onApprove={(requestId) =>
												handleToolApprovalDecision(
													requestId,
													"approving",
													onApproveToolApproval,
												)
											}
											onReject={(requestId) =>
												handleToolApprovalDecision(
													requestId,
													"rejecting",
													onRejectToolApproval,
												)
											}
											onApproveWithScope={(requestId, scope) => {
												const item = pendingToolApprovals.find(
													(p) => p.requestId === requestId,
												);
												const key = item ? grantKey(item.toolName, item.input) : null;
												if (item && key) addGrant(scope, item.sessionId, key);
												void handleToolApprovalDecision(
													requestId,
													"approving",
													onApproveToolApproval,
												);
											}}
											pendingActions={toolApprovalActions}
											requestErrors={toolApprovalErrors}
										/>
									</MessageScrollerItem>
								) : null}
								{askQuestionItems.length > 0 ? (
									<MessageScrollerItem messageId="ask-questions">
										<div
											className="rounded-lg border border-calm-ask/35 bg-calm-ask/12 p-3"
											data-testid="question-card"
										>
											<AgentAskQuestion
												errors={askQuestionErrors}
												items={askQuestionItems}
												onAnswer={handleAskQuestionAnswer}
												pendingAnswers={askQuestionActions}
											/>
										</div>
									</MessageScrollerItem>
								) : null}
							</>
						)}
						{showSwitchTransition ||
						chatTransportState !== "connected" ||
						shouldShowErrorBanner ? (
							<MessageScrollerItem messageId="session-notices">
								{showSwitchTransition ? (
									hasMessages ? (
										<div className="pointer-events-none absolute right-6 top-6 z-20 rounded-full border border-border/70 bg-background/90 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-[1px]">
											<div className="flex items-center gap-1.5">
												<Loader2 className="h-3.5 w-3.5 animate-spin" />
												Switching session...
											</div>
										</div>
									) : (
										<div className="rounded-xl border border-border/70 bg-card p-4">
											<div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
												<Loader2 className="h-4 w-4 animate-spin" />
												Loading session...
											</div>
											<div className="space-y-3">
												<div className="h-4 w-2/5 animate-pulse rounded bg-muted/70" />
												<div className="h-4 w-4/5 animate-pulse rounded bg-muted/70" />
												<div className="h-4 w-3/5 animate-pulse rounded bg-muted/70" />
											</div>
										</div>
									)
								) : null}
								{chatTransportState !== "connected" &&
								!shouldShowErrorBanner ? (
									<div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
										<Loader2 className="h-3.5 w-3.5 animate-spin" />
										{chatTransportState === "reconnecting"
											? "Reconnecting chat..."
											: chatTransportState === "unavailable"
												? "Background service unavailable"
												: "Connecting chat..."}
									</div>
								) : null}
								{shouldShowErrorBanner ? (
									<div className="cline-chat-selectable mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
										{lastErrorMessage?.content !== error ? (
											<RunErrorText text={error ?? ""} />
										) : null}
										{errorAction ? (
											<Button
												className="mt-2"
												onClick={() => void errorAction.onClick()}
												size="sm"
												variant="outline"
											>
												{errorAction.label}
											</Button>
										) : null}
									</div>
								) : null}
							</MessageScrollerItem>
						) : null}
						{showAgentStatus ? (
							<MessageScrollerItem messageId="agent-status">
								<AgentStatus
									listeningDetail={startingLabel ?? activityLabel}
									recoveryInBanner={isFailureBannerKind(routingBannerKind)}
									errorShownAbove={Boolean(error) || Boolean(lastErrorMessage)}
									approvalKind={
										pendingToolApprovals.length === 0 &&
										countPendingMistakeLimitQuestions(pendingAskQuestions) > 0
											? "loop"
											: "tool"
									}
									flavor={mascotState === "working" ? null : (shownQuip?.text ?? null)}
									onFlavorExposed={handleFlavorExposed}
									reasoningRunaway={liveReasoningRunaway}
									retryCountdown={liveRetryCountdown}
									state={mascotState}
									workingDetail={mascotWorkingDetail}
								/>
							</MessageScrollerItem>
						) : null}
					</MessageScrollerContent>
				</MessageScrollerViewport>
				<JumpToLatest messageCount={messages.length} />
				<TranscriptOutline messages={messages} />
				{visibleExpandedImage ? (
					<ChatImageLightbox
						image={visibleExpandedImage}
						onClose={() => setExpandedImage(null)}
					/>
				) : null}
				<CheckpointRestoreDialog
					laterMessageCount={checkpointLaterMessageCount}
					onCancel={() => setCheckpointConfirmation(null)}
					onCompare={onCompareCheckpoint}
					onConfirm={(mode: CheckpointDialogMode) => {
						const confirmation = checkpointConfirmation;
						setCheckpointConfirmation(null);
						if (!confirmation) return;
						if (mode !== "summarize") {
							void handleRestoreCheckpoint(
								confirmation.messageId,
								confirmation.runCount,
								mode,
							);
							return;
						}
						// Summarize from here: build the digest while the later
						// messages still exist, cut the chat back to this point, then
						// hand the digest on so the thread carries on from it.
						const start = messages.findIndex(
							(message) => message.id === confirmation.messageId,
						);
						const digest = summarizeFromHere(messages, start);
						void handleRestoreCheckpoint(
							confirmation.messageId,
							confirmation.runCount,
							"chat",
						).then((restored) => {
							if (restored && digest) onSummarized?.(digest);
						});
					}}
					onReadJournal={onReadRestoreJournal}
					onUndoRestore={onUndoRestore}
					runCount={checkpointConfirmation?.runCount ?? null}
				/>
				<AlertDialog
					open={editConfirmation !== null}
					onOpenChange={(open) => {
						if (!open) {
							setEditConfirmation(null);
						}
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>Edit and restart from here?</AlertDialogTitle>
							<AlertDialogDescription>
								This creates a new session and restores the workspace to its
								checkpoint before placing this message in the composer.
								Workspace and conversation changes after this point will be
								discarded.
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
								onClick={() => {
									const confirmation = editConfirmation;
									setEditConfirmation(null);
									if (confirmation) {
										void handleEditMessage(
											confirmation.messageId,
											confirmation.content,
											confirmation.runCount,
										);
									}
								}}
							>
								Continue
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			</MessageScroller>
		</MessageScrollerProvider>
	);
}

export const ChatMessages = memo(ChatMessagesImpl);

function pruneRequestMap<T extends string>(
	prev: Record<string, T>,
	activeRequestIds: Set<string>,
): Record<string, T> {
	let hasRemoved = false;
	const next: Record<string, T> = {};
	for (const [requestId, value] of Object.entries(prev)) {
		if (activeRequestIds.has(requestId)) {
			next[requestId] = value;
			continue;
		}
		hasRemoved = true;
	}
	return hasRemoved ? next : prev;
}
