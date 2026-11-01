"use client";

import { AgentAskQuestion } from "@cline/ui";
import {
	MessageScroller,
	MessageScrollerButton,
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
import { toast } from "@/hooks/use-toast";
import { setTrayPendingApprovals } from "@/lib/desktop-tray";
import type {
	ChatMessage,
	ChatMessageImage,
	ChatSessionStatus,
} from "@/lib/chat-schema";
import type {
	CheckpointCompare,
	CheckpointRestoreMode,
	RestoreJournalEntry,
} from "@/lib/checkpoint-restore";
import type { ReasoningRunawayLive } from "@/lib/model-guard-notices";
import type { ProviderRetryCountdown } from "@/lib/provider-retry-notice";
import {
	deriveMascotState,
	isFailureBannerKind,
} from "@/lib/rogue-mascot-state";
import { formatRunError } from "@/lib/run-error";
import type { SessionImportTool } from "@/lib/session-import";
import {
	FLAVORS,
	type Flavor,
	flavorKeyForToolCall,
	pickFlavor,
} from "@/lib/status-flavor";
import { stepLabelForTool } from "@/lib/step-status";
import { formatTurnUsage, turnUsageTitle } from "@/lib/turn-usage";
import { cn } from "@/lib/utils";
import { CheckpointRestoreDialog } from "./checkpoint-restore-dialog";
import { ImportedSessionNotice } from "./imported-session-notice";
import { STREAMING_TITLE_CLASS } from "./messages/constants";
import {
	buildPreviousTimestampMap,
	buildUserRunCountMap,
	collapseCompletedWork,
	getThoughtDurationMilliseconds,
	groupChatMessages,
	isMachineryUserMessage,
	recoveredErrorIds,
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
};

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
	onEditMessage,
	onForkSession,
	startingLabel,
	errorAction,
	onProceedWhileRunning,
	onFixCredentials,
	lastFinishReason = null,
	routingBannerKind = null,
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
	// Plain step label for the tool that is running now, and the rare
	// event-earned character line (lib/status-flavor.ts). Both only describe
	// the last tool call of the current run.
	const lastToolStep = useMemo(() => {
		if (lastConversationMessage?.role !== "tool") return null;
		const lastUser = messages.findLastIndex(
			(message) => message.role === "user" && !isMachineryUserMessage(message),
		);
		const entries = messages
			.slice(lastUser + 1)
			.filter((message) => message.role === "tool")
			.map((message, index) => {
				const payload = parseToolPayload(message.content);
				return {
					key: flavorKeyForToolCall(
						{
							toolName: message.meta?.toolName || payload?.toolName,
							input: payload?.input,
							result: payload?.result,
							isError: payload?.isError,
						},
						index === 0,
					),
					at: message.createdAt,
				};
			});
		const payload = parseToolPayload(lastConversationMessage.content);
		return {
			label: stepLabelForTool(
				lastConversationMessage.meta?.toolName || payload?.toolName,
			),
			flavor: pickFlavor(entries),
		};
	}, [messages, lastConversationMessage]);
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
		const start = messages.findIndex(
			(message) => message.id === checkpointConfirmation.messageId,
		);
		if (start < 0) return 0;
		let count = 0;
		for (let index = start + 1; index < messages.length; index++) {
			const role = messages[index].role;
			if (role === "user" || role === "assistant") count++;
		}
		return count;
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
	const recoveredErrors = useMemo(
		() => recoveredErrorIds(messages),
		[messages],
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
	// puts that wait in activityLabel ("Provider busy. Retrying
	// (attempt 3 of 6)."), cleared when the resend goes through. The app's own
	// retry resend is named from the transcript below.
	const characterLines = useCharacterLines();
	// "Connection restored" (S33-01): the provider retry notice cleared while
	// the run is still going, so the resend went through. Once per run, shown
	// for a few seconds, never over any other runtime detail.
	const runIndex = useMemo(
		() =>
			messages.findLastIndex(
				(message) =>
					message.role === "user" && !isMachineryUserMessage(message),
			),
		[messages],
	);
	const previousActivityLabel = useRef(activityLabel);
	const restoredRun = useRef<number | null>(null);
	const [restoredVisible, setRestoredVisible] = useState(false);
	useEffect(() => {
		const previous = previousActivityLabel.current;
		previousActivityLabel.current = activityLabel;
		if (
			previous &&
			/retry/i.test(previous) &&
			!activityLabel &&
			status === "running" &&
			restoredRun.current !== runIndex
		) {
			restoredRun.current = runIndex;
			setRestoredVisible(true);
		}
	}, [activityLabel, status, runIndex]);
	useEffect(() => {
		if (!restoredVisible) return;
		const timer = window.setTimeout(() => setRestoredVisible(false), 6000);
		return () => window.clearTimeout(timer);
	}, [restoredVisible]);
	// An earned character line only when nothing truer is on the strip.
	const earnedFlavor: Flavor | null =
		characterLines &&
		status === "running" &&
		!startingLabel &&
		!activityLabel &&
		!streamingMessageId &&
		!latestTurn.isAwaitingRetryResend
			? restoredVisible
				? FLAVORS.restored
				: (lastToolStep?.flavor ?? null)
			: null;
	const mascotWorkingDetail =
		status === "stopping"
			? "Stopping"
			: (startingLabel ??
				activityLabel ??
				(earnedFlavor
					? earnedFlavor.factual
					: lastToolInProgress
						? (lastToolStep?.label ?? "Running a tool")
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
	const showAgentStatus =
		!showIdleDetails && !showSwitchTransition && mascotState !== "idle";
	// The run strip already says what the activity row would ("Thinking",
	// the starting label or the runtime's activity label, also while
	// listening), so the row is hidden while the strip shows either state.
	const agentStatusCoversActivity =
		showAgentStatus &&
		(mascotState === "working" || mascotState === "listening");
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

	const handleCopyMessage = useCallback(
		async (messageId: string, text: string) => {
			try {
				await navigator.clipboard.writeText(text);
				setCopiedMessageId(messageId);
				window.setTimeout(() => {
					setCopiedMessageId((current) =>
						current === messageId ? null : current,
					);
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
				return;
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
			} catch (err) {
				const message =
					err instanceof Error ? err.message : "Could not restore checkpoint.";
				setCheckpointErrors((prev) => ({ ...prev, [messageId]: message }));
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
									const renderWorkingRow = (child: typeof item) => {
										if (child.type === "tools") {
											return (
												<ToolMessageBlock
													isRunActive={
														isRunActive && itemIndex > lastUserItemIndex
													}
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
												{item.items.map(renderWorkingRow)}
											</MessageScrollerItem>
										);
									}
									if (item.type === "work") {
										return (
											<MessageScrollerItem
												key={`work_${item.id}`}
												messageId={`work_${item.id}`}
											>
												<WorkBlock
													durationMilliseconds={item.durationMilliseconds}
													key={`work_${item.id}`}
													toolCallCount={item.toolCallCount}
													usageLabel={formatTurnUsage(item.usage)}
													usageTitle={turnUsageTitle(item.usage)}
												>
													{item.items.map(renderWorkingRow)}
												</WorkBlock>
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
												isStreaming={streamingMessageId === message.id}
												key={message.id}
												message={message}
												recoveredError={recoveredErrors.has(message.id)}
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
								{pendingToolApprovals.length > 0 ? (
									<MessageScrollerItem messageId="tool-approvals">
										<ToolApprovalPanel
											items={pendingToolApprovals}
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
											pendingActions={toolApprovalActions}
											requestErrors={toolApprovalErrors}
										/>
									</MessageScrollerItem>
								) : null}
								{askQuestionItems.length > 0 ? (
									<MessageScrollerItem messageId="ask-questions">
										<AgentAskQuestion
											errors={askQuestionErrors}
											items={askQuestionItems}
											onAnswer={handleAskQuestionAnswer}
											pendingAnswers={askQuestionActions}
										/>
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
												? "Chat backend unavailable"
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
									flavor={earnedFlavor?.quip ?? null}
									reasoningRunaway={liveReasoningRunaway}
									retryCountdown={liveRetryCountdown}
									state={mascotState}
									workingDetail={mascotWorkingDetail}
								/>
							</MessageScrollerItem>
						) : null}
					</MessageScrollerContent>
				</MessageScrollerViewport>
				<MessageScrollerButton />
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
					onConfirm={(mode) => {
						const confirmation = checkpointConfirmation;
						setCheckpointConfirmation(null);
						if (confirmation) {
							void handleRestoreCheckpoint(
								confirmation.messageId,
								confirmation.runCount,
								mode,
							);
						}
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
