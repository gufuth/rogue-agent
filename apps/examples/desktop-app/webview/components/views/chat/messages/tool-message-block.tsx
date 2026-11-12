"use client";

import { RememberRow } from "./remember-row";
import { AgentCommandOutput, GeneratedMediaContent } from "@cline/ui";
import {
	ToolActivity,
	ToolActivityCode,
	ToolActivityContent,
	ToolActivityDetails,
	ToolActivityTrigger,
} from "@cline/ui/components/agent-chat";
import { ToolFileDiff } from "@cline/ui/components/agent-chat/tool-diff";
import type { ToolLabelPart } from "@cline/ui/components/agent-chat/tool-summary";
import Ansi from "ansi-to-react";
import { AlertCircle, Loader2 } from "lucide-react";
import { memo, type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	type ChatMessage,
	type ChatMessageImage,
	ChatMessageImageSchema,
} from "@/lib/chat-schema";
import { appendCappedCommandOutput } from "@/lib/command-output";
import {
	commandHint,
	describeCommandsPlain,
} from "@/lib/command-plain";
import { requestSendPrompt, TRY_TO_FIX_MESSAGE } from "@/lib/send-prompt-event";
import { failedRowLabel } from "@/lib/failed-label";
import { requestOpenChanges } from "@/lib/open-changes";
import { useChatLevel } from "@/lib/chat-level";
import { cn } from "@/lib/utils";
import { MemoizedMarkdown } from "../../../ui/markdown";
import { IS_DEBUG, STREAMING_TITLE_CLASS } from "./constants";
import { MessageImageCarousel } from "./image-carousel";
import { collapseRows } from "./row-collapse";
import { getToolNameIcon } from "./tool-icons";
import {
	buildToolPresentation,
	interruptedLabelParts,
	extractRunCommandOutput,
	extractSubmitSummaryText,
	formatToolValue,
	fileChangeLine,
	readNamesLabel,
} from "./tool-summaries";

type ProceedWhileRunningHandler = (
	sessionId: string,
	toolCallId?: string,
) => void | Promise<void>;

function ToolLabel({
	parts,
	isRunning,
}: {
	parts: ToolLabelPart[];
	isRunning: boolean;
}) {
	return (
		<span className={cn(isRunning && STREAMING_TITLE_CLASS)}>
			{parts.map((part, index) =>
				part.code ? (
					<span className="font-mono" key={`${index}_${part.text}`}>
						{part.text}
					</span>
				) : (
					<span key={`${index}_${part.text}`}>{part.text}</span>
				),
			)}
		</span>
	);
}

/**
 * Everything raw (the command text, its output, error text, file contents)
 * sits in one closed toggle. The row above it is a plain sentence; the owner
 * never has to open this.
 */
function TechnicalDetails({ children }: { children: ReactNode }) {
	return (
		<details className="mt-1" data-testid="tech-details">
			<summary
				className="cursor-pointer select-none text-[calc(11rem/15)] text-muted-foreground hover:text-foreground"
				title="The exact commands and what came back. You do not need this to follow along."
			>
				Technical details
			</summary>
			<div className="mt-1">{children}</div>
		</details>
	);
}

/**
 * Row icons wear the colour of what the row did: a file written is green, a
 * command or a page started is blue, everything that only looked around
 * (read, search, web, other) stays grey.
 */
const ROW_ICON_TONE: Record<string, string> = {
	command: "text-calm-live",
	edit: "text-calm-done",
};

const ToolCallRow = memo(function ToolCallRow({
	message,
	isRunActive,
	canTryToFix = true,
	repeatCount = 1,
	showOpenChanges = true,
	onExpandImage,
	onProceedWhileRunning,
}: {
	message: ChatMessage;
	isRunActive: boolean;
	/** False on every red row except the latest, so one problem gets one button. */
	canTryToFix?: boolean;
	/** Same red step tried this many times in a row (1 = once). */
	repeatCount?: number;
	/** One "Open changes" per group of edits: only the last file row shows it. */
	showOpenChanges?: boolean;
	onExpandImage?: (image: ChatMessageImage) => void;
	onProceedWhileRunning?: ProceedWhileRunningHandler;
}) {
	const { payload, toolName, inProgress, summary } =
		buildToolPresentation(message);
	// A missing result can outlive its run. Only gate the running display;
	// keep the message intact so a later result can still replace it.
	const isRunning = inProgress && isRunActive;
	// No result and the run is over: the app stopped or crashed mid-call.
	const isInterrupted = inProgress && !isRunActive;
	const isCommand = summary.kind === "command";
	// submit_and_exit carries the run's final answer (scheduled tasks end with
	// it), so surface it expanded and rendered as markdown rather than leaving
	// it collapsed behind a code block.
	const isSubmit = summary.toolName === "submit_and_exit";
	const submitText = isSubmit
		? extractSubmitSummaryText(payload) || summary.outputText || ""
		: "";
	// The generic fallback label ("Submit and exit") describes the tool, not
	// the moment; name the milestone the row represents instead.
	const labelParts = isInterrupted
		? interruptedLabelParts(summary.labelParts)
		: isSubmit
		? [
				{
					text: inProgress
						? "Completing scheduled task"
						: payload?.isError
							? "Scheduled task failed"
							: "Scheduled task completed",
				},
			]
		: summary.labelParts;
	const fileLine = !isInterrupted && !inProgress ? fileChangeLine(summary) : null;
	// Commands read as one plain sentence; the raw command is a small hint.
	const commandTexts = isCommand
		? summary.items.flatMap((item) => (item.type === "command" ? [item.command] : []))
		: [];
	const commandSources = commandTexts.length > 0 ? commandTexts : isCommand ? summary.details : [];
	const plainCommand = isCommand
		? describeCommandsPlain(commandSources, inProgress && !isInterrupted ? "doing" : "done")
		: "";
	const commandHintText = isCommand ? commandHint(commandSources[0] ?? "") : "";
	// "Read: budget.xlsx", never "Read 3 files".
	const readLabel = !isCommand && !inProgress ? readNamesLabel(summary) : null;
	const commandOutputSource = isCommand
		? message.meta?.toolOutput ||
			(payload?.isError
				? ""
				: extractRunCommandOutput(payload?.result) || summary.outputText || "")
		: "";
	const commandOutput = commandOutputSource
		? appendCappedCommandOutput("", commandOutputSource).output
		: "";
	const toolSessionId = message.sessionId;
	const toolCallId = message.meta?.toolCallId;
	const canProceed = Boolean(
		isRunning &&
			isCommand &&
			message.meta?.toolDetachable === true &&
			toolSessionId &&
			onProceedWhileRunning,
	);
	const fileDiffs = summary.items.flatMap((item, index) => {
		if (item.type !== "file") return [];
		const hunks =
			item.hunks ??
			(item.newText !== undefined
				? [{ oldText: item.oldText, newText: item.newText }]
				: null);
		if (hunks) {
			return hunks.map((hunk, hunkIndex) => ({
				key: `${message.id}_diff_${index}_${hunkIndex}`,
				kind: "rich" as const,
				item,
				hunk,
			}));
		}
		return item.diff
			? [
					{
						key: `${message.id}_diff_${index}`,
						kind: "text" as const,
						item,
						hunk: null,
					},
				]
			: [];
	});
	const hasFileDiffs = fileDiffs.length > 0;
	const outputImages = summary.outputMedia.flatMap((media, index) => {
		if (media.modality !== "image") return [];
		const image = ChatMessageImageSchema.safeParse({
			id: `${message.id}_tool_image_${index}`,
			mediaType: media.mediaType,
			data: media.data,
		});
		return image.success ? [image.data] : [];
	});
	const otherOutputMedia = summary.outputMedia.filter(
		(media) => media.modality !== "image",
	);
	// Raw commands and their output never open on their own: they live in the
	// closed "Technical details" toggle. Only the final answer, generated media
	// and the "Proceed while running" button open a row by themselves.
	const shouldAutoOpen =
		Boolean(submitText) ||
		summary.outputMedia.length > 0 ||
		(inProgress && canProceed);
	const [open, setOpen] = useState(shouldAutoOpen);
	const [userToggled, setUserToggled] = useState(false);
	const [isProceeding, setIsProceeding] = useState(false);
	const [proceedError, setProceedError] = useState<string | null>(null);
	useEffect(() => {
		if (shouldAutoOpen && !userToggled) setOpen(true);
	}, [shouldAutoOpen, userToggled]);
	const handleOpenChange = useCallback((nextOpen: boolean) => {
		setUserToggled(true);
		setOpen(nextOpen);
	}, []);
	const handleProceedWhileRunning = useCallback(async () => {
		if (!onProceedWhileRunning || !toolSessionId || isProceeding) return;
		setIsProceeding(true);
		setProceedError(null);
		try {
			await Promise.resolve(onProceedWhileRunning(toolSessionId, toolCallId));
		} catch (error) {
			setProceedError(
				error instanceof Error
					? error.message
					: "Could not detach the running command.",
			);
		} finally {
			setIsProceeding(false);
		}
	}, [isProceeding, onProceedWhileRunning, toolCallId, toolSessionId]);

	// Rogue Agent build 24: a tool can report failure inside a normal result
	// (search_web returns success: false); that row must read failed too.
	const hasError = Boolean(payload?.isError) || summary.failed === true;
	const Icon = getToolNameIcon(toolName);
	const details = summary.details.map((detail, index) => ({
		detail,
		key: `${message.id}_${index}`,
	}));
	const inputPreview =
		IS_DEBUG && payload ? formatToolValue(payload.input) : "";
	const hasTechnicalDetails =
		(isCommand && details.length > 0) ||
		fileDiffs.length > 0 ||
		Boolean(isCommand ? commandOutput : !submitText && summary.outputText) ||
		Boolean(summary.errorText) ||
		Boolean(inputPreview);
	const hasExpandedSections =
		(!isCommand && details.length > 0) ||
		hasTechnicalDetails ||
		Boolean(submitText) ||
		summary.outputMedia.length > 0 ||
		canProceed;

	const activity = (
		<ToolActivity
			className="my-0 min-w-0 flex-1"
			expandable={hasExpandedSections}
			onOpenChange={handleOpenChange}
			open={open}
		>
			<ToolActivityTrigger
				additions={summary.diff?.additions || undefined}
				deletions={summary.diff?.deletions || undefined}
				icon={
					hasError ? (
						<AlertCircle className="size-4 text-calm-fail" />
					) : isInterrupted ? (
						<AlertCircle
							aria-label="Interrupted"
							className="size-4 text-calm-ask"
						/>
					) : (
						<Icon
							className={cn("size-4", ROW_ICON_TONE[summary.kind] ?? "text-calm-t3")}
							data-row-kind={summary.kind}
						/>
					)
				}
				label={
					fileLine ? (
						<span title={fileLine.path}>{fileLine.text}</span>
					) : isCommand ? (
						<span
							className="flex w-full min-w-0 items-baseline gap-2"
							data-testid="command-row"
						>
							<span className={cn("shrink-0", isRunning && STREAMING_TITLE_CLASS)}>
								{isInterrupted ? "Interrupted: " : ""}
								{plainCommand}
								{hasError ? (repeatCount > 1 ? " (did not work, retried)" : " (did not work)") : ""}
							</span>
							{commandHintText ? (
								<span
									className="ml-auto min-w-0 truncate font-mono text-[calc(11rem/15)] text-muted-foreground/70"
									data-testid="command-hint"
									title="The exact command (also under Technical details)."
								>
									{commandHintText}
								</span>
							) : null}
						</span>
					) : readLabel ? (
						<span title={details.map((d) => d.detail).join("\n")}>{readLabel}</span>
					) : (
						hasError ? (
							<span data-testid="failed-label">
								{failedRowLabel(labelParts.map((part) => part.text).join(""), repeatCount)}
							</span>
						) : (
							<ToolLabel isRunning={isRunning} parts={labelParts} />
						)
					)
				}
				showDisclosureIcon={false}
				status={
					hasError || isInterrupted
						? "error"
						: isRunning
							? "running"
							: "success"
				}
			/>
			<ToolActivityContent presentation="rail">
				{!isCommand && details.length > 0 ? (
					<ToolActivityDetails className="whitespace-pre-wrap">
						{details.map(({ detail, key }) => (
							<div key={key}>{detail}</div>
						))}
					</ToolActivityDetails>
				) : null}
				{submitText ? (
					// The summary is the run's final answer: full foreground color,
					// not the panel's muted tool-detail gray.
					<div className="mt-1 min-w-0 max-w-full wrap-break-word text-foreground">
						<MemoizedMarkdown content={submitText} />
					</div>
				) : null}
				{outputImages.length > 0 ? (
					<div className="mt-2">
						<MessageImageCarousel
							images={outputImages}
							onExpandImage={onExpandImage}
						/>
					</div>
				) : null}
				{otherOutputMedia.length > 0 ? (
					<div className="mt-2 flex max-w-2xl flex-col gap-2">
						{otherOutputMedia.map((media, index) => (
							<GeneratedMediaContent
								classNames={{
									audio: "w-full",
									video: "max-h-96 max-w-full rounded-lg",
									file: "text-sm underline",
									unavailable:
										"rounded-lg border border-border bg-muted p-3 text-sm",
								}}
								key={`${message.id}_tool_media_${index}`}
								media={{
									id: `${message.id}_tool_media_${index}`,
									modality: media.modality,
									mediaType: media.mediaType,
									name: media.name,
									source: { type: "base64", data: media.data },
								}}
							/>
						))}
					</div>
				) : null}
				{hasTechnicalDetails ? (
					<TechnicalDetails>
						{isCommand && details.length > 0 ? (
							<ToolActivityDetails className="whitespace-pre-wrap font-mono text-xs">
								{details.map(({ detail, key }) => (
									<div key={key}>{`$ ${detail}`}</div>
								))}
							</ToolActivityDetails>
						) : null}
						{fileDiffs.map((entry) =>
							entry.kind === "rich" && entry.hunk ? (
								<ToolFileDiff
									className="mt-1"
									fragment={entry.item.fragment}
									key={entry.key}
									newText={entry.hunk.newText}
									oldText={entry.hunk.oldText}
									path={entry.item.path}
								/>
							) : (
								<ToolActivityCode
									className="mt-1 overflow-x-auto text-xs"
									key={entry.key}
								>
									{entry.item.diff}
								</ToolActivityCode>
							),
						)}
						{commandOutput ? (
							<AgentCommandOutput isRunning={isRunning} output={commandOutput}>
								<Ansi>{commandOutput}</Ansi>
							</AgentCommandOutput>
						) : !submitText && summary.outputText ? (
							<ToolActivityCode className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">
								{summary.outputText}
							</ToolActivityCode>
						) : null}
						{isCommand && message.meta?.toolOutputTruncated ? (
							<p className="mt-1 text-xs text-muted-foreground">
								Output was cut. The model may have seen a shortened version. You can
								raise the limit in Settings.
							</p>
						) : null}
						{inputPreview ? (
							<div className="space-y-1">
								<div className="text-[calc(11rem/15)] uppercase tracking-wide text-muted-foreground/80">
									Input
								</div>
								<ToolActivityCode className="text-sm">
									{inputPreview}
								</ToolActivityCode>
							</div>
						) : null}
						{summary.errorText ? (
							<div className="mt-1 break-words text-destructive">
								{summary.errorText}
							</div>
						) : null}
					</TechnicalDetails>
				) : null}
				{canProceed ? (
					<div className="mt-2 space-y-1.5">
						<Button
							disabled={isProceeding}
							onClick={() => void handleProceedWhileRunning()}
							size="sm"
							type="button"
							variant="outline"
						>
							{isProceeding ? (
								<Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
							) : null}
							Proceed while running
						</Button>
						{proceedError ? (
							<div className="text-xs text-destructive">{proceedError}</div>
						) : null}
					</div>
				) : null}
			</ToolActivityContent>
		</ToolActivity>
	);
	// A failed step offers the next move instead of a dead end. It sends a
	// plain, visible message; it only shows once the run has stopped.
	const tryToFix =
		hasError && canTryToFix && !inProgress && !isRunActive ? (
			<button
				className="shrink-0 rounded border border-border px-1.5 py-0.5 text-xs font-medium text-foreground hover:bg-muted"
				data-testid="try-to-fix"
				onClick={() => requestSendPrompt(TRY_TO_FIX_MESSAGE)}
				title="Ask the agent to try this another way. It sends a short message you can see."
				type="button"
			>
				Try to fix
			</button>
		) : null;
	if (!fileLine) {
		// A failure that is still a problem wears red: icon, 12% fill, 35% border.
		return hasError ? (
			<div
				className="flex items-start gap-2 rounded-md border border-calm-fail/35 bg-calm-fail/12 px-2"
				data-testid="failed-step-row"
			>
				{activity}
				{tryToFix}
			</div>
		) : (
			activity
		);
	}
	// A file change is one line plus a button; the code itself stays under
	// "Technical details" in the row.
	return (
		<div className="flex items-start gap-2" data-testid="file-change-row">
			{activity}
			{showOpenChanges ? (
				<button
					className="shrink-0 rounded px-1.5 py-0.5 text-[calc(12rem/15)] font-medium text-calm-t3 hover:bg-calm-s1 hover:text-calm-t1"
					onClick={requestOpenChanges}
					title="Open the list of every file the agent changed."
					type="button"
				>
					Open changes
				</button>
			) : null}
		</div>
	);
});

export const ToolMessageBlock = memo(
	function ToolMessageBlock({
		messages,
		isRunActive,
		fixOnlyId,
		onExpandImage,
		onProceedWhileRunning,
	}: {
		messages: ChatMessage[];
		isRunActive: boolean;
		/** When set, only this message offers "Try to fix". */
		fixOnlyId?: string;
		onExpandImage?: (image: ChatMessageImage) => void;
		onProceedWhileRunning?: ProceedWhileRunningHandler;
	}) {
		const [level] = useChatLevel();
		if (messages.length === 0) return null;
		const collapsed = collapseRows(messages, level);
		const lastFileIndex = messages.reduce((last, m, i) => {
			const { summary, inProgress } = buildToolPresentation(m);
			return !inProgress && fileChangeLine(summary) ? i : last;
		}, -1);
		return (
			<div className="flex flex-col gap-2">
				{collapsed.rows.map(({ message, count }) => (
					<div className="relative" key={message.id}>
						{buildToolPresentation(message).toolName === "remember" ? (
							<RememberRow message={message} />
						) : (
						<ToolCallRow
							showOpenChanges={messages.indexOf(message) === lastFileIndex}
							canTryToFix={fixOnlyId === undefined || fixOnlyId === message.id}
							repeatCount={count}
							isRunActive={isRunActive}
							message={message}
							onExpandImage={onExpandImage}
							onProceedWhileRunning={onProceedWhileRunning}
						/>
						)}
						{count > 1 ? (
							<span
								className="pointer-events-none absolute right-2 top-1.5 text-[calc(12rem/15)] tabular-nums text-calm-t3"
								data-testid="row-count"
							>
								{count} times
							</span>
						) : null}
					</div>
				))}
				{collapsed.hidden > 0 ? (
					<p className="px-2 text-[calc(12rem/15)] text-calm-t3" data-testid="hidden-steps">
						{collapsed.hidden} other {collapsed.hidden === 1 ? "step" : "steps"}, shown at Everything
					</p>
				) : null}
			</div>
		);
	},
	(prev, next) =>
		prev.isRunActive === next.isRunActive &&
		prev.fixOnlyId === next.fixOnlyId &&
		prev.messages.length === next.messages.length &&
		prev.messages.every((message, index) => message === next.messages[index]) &&
		prev.onExpandImage === next.onExpandImage &&
		prev.onProceedWhileRunning === next.onProceedWhileRunning,
);
