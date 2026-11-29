"use client";

import {
	AlertTriangle,
	Ban,
	Check,
	Circle,
	HelpCircle,
	Loader2,
	PanelRightOpen,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { RunEndActions } from "@/components/run-end-actions";
import type { ChatMessage } from "@/lib/chat-schema";
import { contextLeft, contextWord } from "@/lib/context-meter";
import {
	currentStage,
	finalizePlan,
	isPlanStale,
	type Plan,
	planCounts,
	replayPlan,
	type Stage,
	type StageStatus,
	shortLabel,
	stageDurationMs,
	stripPaths,
} from "@/lib/plan-state";
import { formatSpendUsd } from "@/lib/routing/spend-today";
import { cleanLocalUrl, doneInText, type RunEndSummary } from "@/lib/run-end";
import { foldStageCalls, unnamedStepsText } from "@/lib/stage-calls";
import { UNKNOWN_STEP_LABEL } from "@/lib/step-status";
import { requestRollBack, scrollChatToMessage } from "@/lib/run-events";
import {
	advanceWorkClock,
	deriveRunProgress,
	describeToolCall,
	formatElapsed,
	NEW_WORK_CLOCK,
	type RunLight,
	type WorkClock,
	workedMs,
} from "@/lib/run-progress";
import { cn } from "@/lib/utils";
import { detectRepeat } from "@/lib/may-be-stuck";
import { whereAreYouAt } from "@/lib/where-at";

const LIGHT_TEXT: Record<RunLight, string> = {
	working: "Running",
	quiet: "Running",
	stuck: "Blocked",
	"needs-you": "Needs you",
};

/** The state word wears the colour that has that one job. */
type EndKey = "ready" | "done" | "failed" | "stopped";

/** Wave 10: how a run that is no longer busy is named. Failed is never green. */
function endKeyFor(status: string): EndKey {
	switch (status) {
		case "completed":
			return "done";
		case "failed":
		case "error":
			return "failed";
		case "cancelled":
			return "stopped";
		default:
			return "ready";
	}
}

const END_WORD: Record<EndKey, string> = {
	ready: "Ready",
	done: "Done",
	failed: "Failed",
	stopped: "Stopped",
};

const END_HINT: Record<EndKey, string> = {
	ready: "The agent has stopped.",
	done: "The agent finished.",
	failed: "The run failed. Look at the last step for why.",
	stopped: "You stopped the run. Work it already did is kept.",
};

const END_WORD_STYLE: Record<EndKey, string> = {
	ready: "text-calm-done",
	done: "text-calm-done",
	failed: "text-calm-fail",
	stopped: "text-calm-t2",
};

const END_DOT_STYLE: Record<EndKey, string> = {
	ready: "bg-calm-done",
	done: "bg-calm-done",
	failed: "bg-calm-fail",
	stopped: "bg-calm-t3",
};

const LIGHT_WORD_STYLE: Record<RunLight | "ready", string> = {
	working: "text-calm-live",
	quiet: "text-calm-live",
	stuck: "text-calm-fail",
	"needs-you": "text-calm-ask",
	ready: "text-calm-done",
};

const LIGHT_DOT_STYLE: Record<RunLight | "ready", string> = {
	working: "bg-calm-live calm-pulse",
	quiet: "bg-calm-live",
	stuck: "bg-calm-fail",
	"needs-you": "bg-calm-ask",
	ready: "bg-calm-done",
};

const LIGHT_HINT: Record<RunLight, string> = {
	working: "The agent is busy.",
	quiet: "Nothing has happened for a little while. It may just be thinking.",
	stuck: "Nothing has happened for a long time. You can stop it.",
	"needs-you": "The agent is waiting for your answer and will not carry on without it.",
};

const STAGE_WORD: Record<StageStatus, string> = {
	pending: "Waiting",
	doing: "In progress",
	done: "Done",
	not_done: "Not done",
	blocked: "Blocked",
};

function StageIcon({ status }: { status: StageStatus }) {
	const common = "size-3.5 shrink-0";
	switch (status) {
		case "done":
			return <Check aria-hidden="true" className={cn(common, "text-calm-done")} />;
		case "doing":
			return <Loader2 aria-hidden="true" className={cn(common, "animate-spin text-calm-live")} />;
		case "blocked":
			return <AlertTriangle aria-hidden="true" className={cn(common, "text-calm-ask")} />;
		case "not_done":
			return <Ban aria-hidden="true" className={cn(common, "text-calm-fail")} />;
		default:
			return <Circle aria-hidden="true" className={cn(common, "text-calm-t3")} />;
	}
}

function describeForReplay(toolName: string, input: unknown): string {
	return describeToolCall(toolName, input);
}

function StageRow({
	stage,
	index,
	now,
	calls,
	open,
	onToggle,
	nowText,
}: {
	stage: Stage;
	index: number;
	now: number;
	calls: ReturnType<typeof replayPlan>["callsByStage"][string];
	open: boolean;
	onToggle: () => void;
	/** What the agent is doing right now, in plain words; shown under the current stage. */
	nowText: string;
}) {
	const ms = stageDurationMs(stage, now);
	const callCount = calls?.length ?? 0;
	const folded = foldStageCalls(calls ?? []);
	const proof = stage.status === "done" && stage.evidence ? shortLabel(stage.evidence, 100, 16) : "";
	const reasonLine =
		stage.status === "not_done" || stage.status === "blocked"
			? shortLabel(stage.reason ?? "", 120, 20)
			: "";
	const meta =
		stage.status === "pending"
			? "Waiting"
			: [
					ms !== null ? formatElapsed(ms) : null,
					callCount > 0 ? `${callCount} ${callCount === 1 ? "step" : "steps"}` : null,
				]
					.filter(Boolean)
					.join(" · ") || STAGE_WORD[stage.status];
	const doing = stage.status === "doing";
	return (
		<li data-stage-id={stage.id} data-stage-status={stage.status}>
			<button
				aria-expanded={open}
				className="flex w-full items-start gap-2 rounded-md px-3 py-1.5 text-left hover:bg-calm-s2"
				onClick={onToggle}
				title={
					callCount > 0
						? "Show what the agent did in this stage."
						: "Nothing was recorded under this stage yet."
				}
				type="button"
			>
				<span className="mt-0.5">
					<StageIcon status={stage.status} />
				</span>
				<span className="min-w-0 flex-1">
					<span
						className={cn(
							"block whitespace-normal break-words text-[13px] leading-snug",
							doing ? "font-medium text-calm-t1" : "text-calm-t2",
							stage.status === "not_done" && "line-through decoration-1",
						)}
						data-testid="stage-name"
					>
						{index + 1}. {stage.label}
					</span>
					<span className="mt-0.5 block text-[12px] tabular-nums text-calm-t3">{meta}</span>
					{doing && nowText ? (
						<span
							className="mt-0.5 block whitespace-normal break-words text-[12px] text-calm-t2"
							data-testid="stage-now"
						>
							Now: {nowText}
						</span>
					) : null}
					{reasonLine ? (
						<span className="mt-0.5 block whitespace-normal break-words text-[12px] text-calm-t3">
							{reasonLine}
						</span>
					) : null}
				</span>
			</button>
			{open ? (
				<ul
					className="mb-1 ml-9 mr-3 space-y-0.5 border-l border-calm-line pl-2 text-[12px] text-calm-t3"
					data-testid="stage-calls"
				>
					{proof ? (
						<li className="text-calm-t2" data-testid="stage-proof">
							Proof: {proof}
						</li>
					) : null}
					{callCount === 0 ? (
						proof ? null : (
							<li>No steps recorded for this stage.</li>
						)
					) : (
						<>
							{folded.rows.map((call) => (
								<li key={call.id}>
									<button
										className="flex w-full gap-2 rounded text-left hover:text-calm-t1"
										data-testid="stage-call"
										onClick={() => scrollChatToMessage(call.id)}
										title="Show this step in the chat."
										type="button"
									>
										<span className="min-w-0 flex-1 whitespace-normal break-words">
											{stripPaths(call.label)}
											{call.count > 1 ? ` (${call.count} times)` : ""}
										</span>
										<span className="shrink-0">
											{call.failed ? "Failed" : call.done ? "Done" : "Running"}
										</span>
									</button>
								</li>
							))}
							{folded.unnamed > 0 ? (
								<li>
									<button
										className="flex w-full gap-2 rounded text-left hover:text-calm-t1"
										data-testid="stage-unnamed"
										onClick={() => folded.unnamedFirstId && scrollChatToMessage(folded.unnamedFirstId)}
										title="Show the first of these steps in the chat."
										type="button"
									>
										{unnamedStepsText(folded.unnamed, folded.rows.length > 0)}
									</button>
								</li>
							) : null}
						</>
					)}
				</ul>
			) : null}
		</li>
	);
}

/**
 * The run's progress, in one of two shapes. "pane" is the right-hand column:
 * state word and clock, every stage by its full name, what the agent is doing
 * now, Where are you at, Stop, then the quiet extras and this job's cost.
 * "line" is all that is left of it when the pane is closed: one 28 px line.
 * The light turns amber, then red, when nothing has moved for a while, and
 * says so in words (never colour alone). "Needs you" never times out.
 */
export function RunProgressBar({
	status,
	messages,
	pendingApprovals,
	pendingQuestions,
	streaming,
	agentsRunning,
	costUsd,
	onStop,
	className,
	variant = "pane",
	extras,
	onOpenPane,
	runEnd,
	onRollBack,
	contextUsed,
	contextWindow,
	providerId,
}: {
	status: string;
	messages: ChatMessage[];
	pendingApprovals: number;
	pendingQuestions: number;
	streaming: boolean;
	agentsRunning: number;
	/** This job's spend so far, shown once at the bottom of the pane. */
	costUsd?: number;
	filesChanged?: number;
	onStop?: () => void;
	className?: string;
	variant?: "pane" | "line";
	/** Quiet group under Stop: servers the agent started, what the app did on its own. */
	extras?: ReactNode;
	/** The line is a button that opens the pane when this is given. */
	onOpenPane?: () => void;
	/** What the finished run made; drives the "What it made" card or the thin line's buttons. */
	runEnd?: RunEndSummary | null;
	onRollBack?: () => void;
	/** Tokens in the chat so far and the model's window, for the context bar. */
	contextUsed?: number;
	contextWindow?: number;
	/** Active provider id so local cold-starts show connecting/loading states. */
	providerId?: string;
}) {
	const [now, setNow] = useState(() => Date.now());
	const lastActivity = useRef(Date.now());
	const [atOpen, setAtOpen] = useState(false);
	const [waitedKey, setWaitedKey] = useState<string | null>(null);
	// Stage rows open by themselves while current; a click overrides that.
	const [stageOpen, setStageOpen] = useState<Record<string, boolean>>({});
	const needsYouSince = useRef<number | null>(null);
	const clock = useRef<WorkClock>(NEW_WORK_CLOCK);
	const clockRun = useRef<number>(Number.NaN);
	const streamStatsRef = useRef<{
		startedAt: number;
		firstTokenAt: number | null;
		baselineChars: number;
		lastChars: number;
	}>({ startedAt: 0, firstTokenAt: null, baselineChars: 0, lastChars: 0 });

	// Any change to the transcript (a streamed token, a tool result) or to the
	// run status counts as the agent moving.
	useEffect(() => {
		lastActivity.current = Date.now();
	}, [messages, status, pendingApprovals, pendingQuestions]);

	const busy = status === "starting" || status === "running" || status === "stopping";
	useEffect(() => {
		const lastMsg = messages[messages.length - 1];
		const lastChars = lastMsg?.role === "assistant" ? lastMsg.content.length : 0;
		if (busy && streamStatsRef.current.startedAt === 0) {
			streamStatsRef.current = {
				startedAt: Date.now(),
				firstTokenAt: streaming && lastChars > 0 ? Date.now() : null,
				baselineChars: lastChars,
				lastChars,
			};
		} else if (busy) {
			if (streaming && lastChars > streamStatsRef.current.baselineChars && streamStatsRef.current.firstTokenAt === null) {
				streamStatsRef.current.firstTokenAt = Date.now();
			}
			streamStatsRef.current.lastChars = lastChars;
		} else if (!busy && !streaming) {
			streamStatsRef.current.startedAt = 0;
		}
	}, [busy, messages, streaming]);

	useEffect(() => {
		if (!busy) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [busy]);

	const replay = useMemo(() => replayPlan(messages, describeForReplay), [messages]);

	const progress = useMemo(
		() =>
			deriveRunProgress({
				status,
				messages,
				now,
				lastActivityAt: lastActivity.current,
				pendingApprovals,
				pendingQuestions,
				streaming,
				providerId,
			}),
		[status, messages, now, pendingApprovals, pendingQuestions, streaming, providerId],
	);

	// Track how long the agent has waited on the owner. Only a real answer
	// (nothing pending any more) clears it; time never does.
	const waiting = pendingApprovals + pendingQuestions > 0;
	if (waiting && needsYouSince.current === null) needsYouSince.current = Date.now();
	if (!waiting && needsYouSince.current !== null) needsYouSince.current = null;

	// The plan counts for this job only if it was touched after the owner's
	// latest prompt; a leftover from an earlier job is not shown.
	const livePlan: Plan | null =
		replay.plan && (replay.lastUserAt === null || replay.plan.updatedAt >= replay.lastUserAt)
			? replay.plan
			: null;
	const repeat = useMemo(() => (busy ? detectRepeat(messages) : null), [busy, messages]);
	const plan = livePlan && !busy ? finalizePlan(livePlan, now) : livePlan;

	if (!progress && !plan && !runEnd && variant === "line") return null;

	const light: RunLight = progress?.light ?? "quiet";
	const quietFor = Math.floor((now - lastActivity.current) / 1000);
	// The work clock starts at the owner's prompt and stops while they are asked.
	const startedAt = progress?.startedAt ?? Number.NaN;
	if (!busy) {
		clock.current = NEW_WORK_CLOCK;
		clockRun.current = Number.NaN;
	} else {
		if (!Object.is(clockRun.current, startedAt)) {
			clock.current = NEW_WORK_CLOCK;
			clockRun.current = startedAt;
		}
		clock.current = advanceWorkClock(clock.current, now, waiting);
	}
	const worked = Number.isFinite(startedAt)
		? formatElapsed(workedMs(startedAt, now, clock.current))
		: null;
	const counts = plan ? planCounts(plan) : null;
	const stage = plan && busy ? currentStage(plan) : null;
	const stale =
		plan && busy
			? isPlanStale({ plan, now, toolCallsSincePlanUpdate: replay.toolCallsSincePlanUpdate })
			: false;
	const waitedFor =
		needsYouSince.current !== null ? formatElapsed(now - needsYouSince.current) : null;
	// Only a step the agent is really on. "Thinking" and "Writing the answer"
	// are guesses that read wrong while commands run, so show nothing instead.
	const rawActivity = progress?.nowLabel ?? "";
	const activity =
		rawActivity === "Writing the answer" ||
			rawActivity === "Thinking" ||
			rawActivity === UNKNOWN_STEP_LABEL
				? ""
				: rawActivity;
	const lightKey: RunLight | "ready" = busy ? light : "ready";
	const endKey = endKeyFor(status);
	const word = !busy ? END_WORD[endKey] : LIGHT_TEXT[light];
	const stageText = counts
		? `stage ${busy ? (counts.currentIndex ?? counts.done) : counts.done} of ${counts.total}`
		: "";
	const changeNote = plan?.changeNote ? shortLabel(plan.changeNote, 60, 12) : "";
	const stateWord = (
		<span
			aria-live="polite"
			className="flex shrink-0 items-center gap-2"
			role="status"
			title={busy ? LIGHT_HINT[light] : END_HINT[endKey]}
		>
			<span
				aria-hidden="true"
				className={cn(
					"size-2 shrink-0 rounded-full",
					busy ? LIGHT_DOT_STYLE[lightKey] : END_DOT_STYLE[endKey],
				)}
			/>
			<span
				className={cn(
					"text-[13px] font-semibold",
					busy ? LIGHT_WORD_STYLE[lightKey] : END_WORD_STYLE[endKey],
				)}
				data-testid="state-word"
			>
				{word}
			</span>
		</span>
	);

	const banners = (
		<>
			{busy && repeat && repeat.key !== waitedKey && light !== "needs-you" ? (
				<div
					className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-md border border-calm-ask/35 bg-calm-ask/12 px-2 py-1.5 text-[12px] text-calm-t1"
					data-testid="may-be-stuck"
					role="alert"
				>
					<span className="min-w-0 flex-1 font-medium">May be stuck. {repeat.text}</span>
					{onStop ? (
						<button
							className="rounded-md border border-calm-line px-1.5 py-0.5 font-medium hover:bg-calm-s2"
							onClick={onStop}
							title="Stop the agent now. Work it already did is kept."
							type="button"
						>
							Stop
						</button>
					) : null}
					<button
						className="rounded-md border border-calm-line px-1.5 py-0.5 font-medium hover:bg-calm-s2"
						data-testid="keep-waiting"
						onClick={() => setWaitedKey(repeat.key)}
						title="Hide this warning and let it keep trying. It never stops by itself."
						type="button"
					>
						Keep waiting
					</button>
				</div>
			) : null}
			{variant === "line" && busy && light === "needs-you" ? (
				<p
					className="mx-3 mb-2 rounded-md border border-calm-ask/35 bg-calm-ask/12 px-2 py-1.5 text-[12px] font-medium text-calm-t1"
					data-testid="needs-you-banner"
					role="alert"
				>
					Waiting for you{waitedFor ? ` for ${waitedFor}` : ""}. The agent will not carry on until you answer
					{worked ? `. The clock is paused at ${worked}.` : "."}
				</p>
			) : null}
		</>
	);

	if (variant === "line") {
		const text = [stageText, worked].filter(Boolean).join(" · ");
		const inner = (
			<>
				{stateWord}
				{text ? <span className="tabular-nums text-calm-t3">{`· ${text}`}</span> : null}
			</>
		);
		return (
			<div
				className={cn("w-full shrink-0", className)}
				data-light={busy ? light : "finished"}
				data-testid="run-progress-bar"
				data-variant="line"
			>
				{banners}
				{onOpenPane ? (
					<button
						className="mx-auto flex h-7 w-full max-w-3xl items-center gap-2 px-3 text-left text-[12px] text-calm-t3 hover:text-calm-t1"
						data-testid="progress-line"
						onClick={onOpenPane}
						title="Show the progress pane: every stage, what it is doing now, Stop."
						type="button"
					>
						{inner}
						<PanelRightOpen aria-hidden="true" className="ml-auto size-3.5 shrink-0" />
					</button>
				) : (
					<div
						className="mx-auto flex h-7 w-full max-w-3xl items-center gap-2 px-3 text-[12px] text-calm-t3"
						data-testid="progress-line"
					>
						{inner}
					</div>
				)}
				{runEnd && !busy ? (
					<div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-3 pb-1" data-testid="line-actions">
						<span className="text-[12px] text-calm-t2">{doneInText(runEnd)}</span>
						<RunEndActions
							onRollBack={onRollBack ?? (() => requestRollBack(runEnd.runId))}
							summary={runEnd}
						/>
					</div>
				) : null}
			</div>
		);
	}

	const madeUrl = runEnd?.url ? cleanLocalUrl(runEnd.url) : null;
	const hasStages = Boolean(plan && plan.stages.length > 0);
	const ctxLeft = contextLeft(contextUsed ?? 0, contextWindow);
	const stats = streamStatsRef.current;
	const ttftSec =
		stats.startedAt > 0 && stats.firstTokenAt !== null
			? ((stats.firstTokenAt - stats.startedAt) / 1000).toFixed(1)
			: null;
	const streamElapsedSec =
		stats.firstTokenAt !== null ? Math.max(0.2, (now - stats.firstTokenAt) / 1000) : 0;
	const approxTokens = Math.max(0, Math.round((stats.lastChars - stats.baselineChars) / 4));
	const tokPerSec =
		streaming && streamElapsedSec > 0 && approxTokens >= 4
			? Math.round(approxTokens / streamElapsedSec)
			: null;

	return (
		<aside
			aria-label="Progress"
			className={cn(
				"flex min-h-0 w-72 shrink-0 flex-col self-stretch overflow-hidden border-l border-calm-line bg-calm-s1 text-[12px] text-calm-t3",
				className,
			)}
			data-light={busy ? light : "finished"}
			data-testid="run-progress-bar"
			data-variant="pane"
		>
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-calm-line px-3 py-2.5">
				<div className="min-w-0">
					{stateWord}
					{busy && (tokPerSec !== null || ttftSec !== null) ? (
						<div className="mt-0.5 font-mono text-[11px] tabular-nums text-calm-t3" data-testid="run-speed-readout">
							{tokPerSec !== null ? `${tokPerSec} tok/s` : ""}
							{tokPerSec !== null && ttftSec !== null ? " · " : ""}
							{ttftSec !== null ? `${ttftSec}s TTFT` : ""}
						</div>
					) : null}
				</div>
				{busy && worked ? (
					<span className="tabular-nums" data-testid="run-clock">
						{worked}
					</span>
				) : null}
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto py-2" data-testid="pane-body">
				{banners}
				{hasStages && plan ? (
					<>
						{stale ? (
							<p
								className="mx-3 mb-1 flex items-center gap-1 text-calm-ask"
								data-testid="plan-stale"
								title="The agent has done a lot of work without updating this list."
							>
								<AlertTriangle aria-hidden="true" className="size-3" />
								Plan may be out of date
							</p>
						) : null}
						{changeNote ? (
							<p className="mx-3 mb-1 text-calm-t3" data-testid="plan-change-note">
								Plan updated: {changeNote}
							</p>
						) : null}
						<ol className="space-y-0.5" data-testid="stage-list">
							{plan.stages.map((s, i) => (
								<StageRow
									calls={replay.callsByStage[s.id] ?? []}
									index={i}
									key={s.id}
									now={now}
									nowText={stage?.id === s.id ? activity : ""}
									onToggle={() =>
										setStageOpen((cur) => ({ ...cur, [s.id]: !(cur[s.id] ?? s.status === "doing") }))
									}
									open={stageOpen[s.id] ?? s.status === "doing"}
									stage={s}
								/>
							))}
						</ol>
					</>
				) : (
					<p
						className="mx-3 whitespace-normal break-words text-[13px] text-calm-t2"
						data-testid="stage-now"
					>
						{busy
							? activity
								? `Now: ${activity}`
								: "Working"
							: progress
								? "Finished"
								: "Nothing running yet."}
					</p>
				)}
				{runEnd && !busy ? (
					<section
						aria-label="What it made"
						className="mx-3 mt-3 space-y-1.5 rounded-md border border-calm-line bg-calm-s2 px-2.5 py-2"
						data-testid="what-it-made"
					>
						<p className="font-medium text-calm-t1">What it made</p>
						{madeUrl ? (
							<p className="break-all text-calm-t2" data-testid="made-url">
								{madeUrl}
							</p>
						) : null}
						{runEnd.filesChanged > 0 ? (
							<p className="text-calm-t2" data-testid="made-files">
								Changed in this run: {runEnd.filesChanged} {runEnd.filesChanged === 1 ? "file" : "files"}{" "}
								<span className="font-mono tabular-nums">
									<span className="text-calm-done">+{runEnd.additions}</span>{" "}
									<span className={runEnd.deletions > 0 ? "text-calm-fail" : "text-calm-t3"}>
										-{runEnd.deletions}
									</span>
								</span>
							</p>
						) : null}
						<p className="text-calm-t3" data-testid="made-done">
							{doneInText(runEnd)}
						</p>
						<RunEndActions
							onRollBack={onRollBack ?? (() => requestRollBack(runEnd.runId))}
							summary={runEnd}
						/>
					</section>
				) : null}
				{ctxLeft !== null ? (
					<div className="mx-3 mt-3" data-testid="context-bar">
						<div className="mb-1 flex items-baseline justify-between text-calm-t3">
							<span>Chat memory</span>
							<span className="text-calm-t2" data-testid="context-word">
								{contextWord(ctxLeft)}
							</span>
						</div>
						<div
							aria-hidden="true"
							className="h-1 overflow-hidden rounded-full bg-calm-s2"
						>
							<div
								className={cn(
									"h-full rounded-full",
									ctxLeft > 0.5 ? "bg-calm-live" : ctxLeft >= 0.2 ? "bg-calm-ask" : "bg-calm-fail",
								)}
								style={{ width: `${Math.round((1 - ctxLeft) * 100)}%` }}
							/>
						</div>
					</div>
				) : null}
			</div>

			{busy && light === "needs-you" ? (
				<div
					className="mx-3 mb-2 shrink-0 rounded-md border border-calm-ask/35 bg-calm-ask/12 px-2.5 py-2 text-calm-t1"
					data-testid="needs-you-card"
					role="alert"
				>
					<button
						className="block w-full text-left"
						onClick={() => scrollChatToMessage("tool-approvals") || scrollChatToMessage("ask-questions")}
						title="Jump to the question in the chat."
						type="button"
					>
						<p className="font-medium">
							Needs you ({pendingApprovals + pendingQuestions})
						</p>
						{pendingApprovals > 0 ? (
							<p className="text-calm-t2">
								{pendingApprovals} {pendingApprovals === 1 ? "approval" : "approvals"} waiting
							</p>
						) : null}
						{pendingQuestions > 0 ? (
							<p className="text-calm-t2">
								{pendingQuestions} {pendingQuestions === 1 ? "question" : "questions"} waiting
							</p>
						) : null}
						<p className="text-calm-t3">
							Waiting{waitedFor ? ` for ${waitedFor}` : ""}
							{worked ? `. The clock is paused at ${worked}.` : "."}
						</p>
					</button>
				</div>
			) : null}

			<div
				className="max-h-[45%] shrink-0 space-y-2 overflow-y-auto border-t border-calm-line px-3 py-2.5"
				data-testid="pane-footer"
			>
				{busy && atOpen ? (
					<div
						className="space-y-1 rounded-md bg-calm-s2 px-2 py-1.5 text-[12px] text-calm-t2"
						data-testid="where-at-answer"
						role="status"
					>
						{whereAreYouAt({
							busy,
							stageLabel: stage ? shortLabel(stage.label) : null,
							stageIndex: counts?.currentIndex ?? null,
							stageTotal: counts?.total ?? null,
							activity,
							worked,
							steps: progress?.stepsDone ?? 0,
							costText: costUsd !== undefined && costUsd > 0 ? formatSpendUsd(costUsd) : null,
							waitingOnYou: light === "needs-you",
							waitedFor,
						}).map((line) => (
							<p key={line}>{line}</p>
						))}
					</div>
				) : null}
				{busy ? (
					<div className="flex items-center gap-2">
						<button
							aria-expanded={atOpen}
							className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left text-calm-t2 hover:bg-calm-s2 hover:text-calm-t1"
							data-testid="where-at-button"
							onClick={() => setAtOpen((v) => !v)}
							title="A quick plain answer about what it is doing. It costs nothing and does not interrupt the work."
							type="button"
						>
							<HelpCircle aria-hidden="true" className="size-3.5 shrink-0" />
							Where are you at?
						</button>
						{onStop ? (
							<button
								className="shrink-0 rounded-md border border-calm-line px-2.5 py-1 text-[12px] font-medium text-calm-t1 hover:bg-calm-s2"
								data-testid="pane-stop"
								onClick={onStop}
								title="Stop the agent now. Work it already did is kept."
								type="button"
							>
								Stop
							</button>
						) : null}
					</div>
				) : null}
				{extras ? (
					<div className="space-y-1" data-testid="pane-extras">
						{extras}
					</div>
				) : null}
				{costUsd !== undefined && costUsd > 0 ? (
					<p className="tabular-nums" data-testid="pane-cost" title="What this job has cost so far.">
						This job: {formatSpendUsd(costUsd)}
					</p>
				) : null}
			</div>
		</aside>
	);
}
