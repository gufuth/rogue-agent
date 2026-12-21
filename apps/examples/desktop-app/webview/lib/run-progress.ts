import type { ChatMessage, ChatSessionStatus } from "@/lib/chat-schema";
import { isMachineryUserMessage } from "@/components/views/chat/messages/group-messages";
import {
	buildToolPresentation,
	parseToolPayload,
} from "@/components/views/chat/messages/tool-summaries";
import { describeCommandPlainRunning } from "@/lib/command-plain";
import { isLocalProvider } from "@/lib/local-providers";
import { isPlanToolName, type Plan, planCounts, currentStage, shortLabel } from "@/lib/plan-state";
import type { LiveTurnTelemetry } from "@/hooks/use-chat-session";
import type { GpuMemorySnapshot } from "@/lib/desktop-client";
import { singleCommand, stepLabelForTool } from "@/lib/step-status";
import { targetPaths } from "@/lib/status-flavor";

/**
 * What the always-visible run bar shows. Everything here restates real state:
 * the run status, the last tool call, and how long it has been since anything
 * moved. It never guesses at progress.
 */
export type RunLight = "working" | "quiet" | "stuck" | "needs-you";

export type RunProgress = {
	light: RunLight;
	/** One plain sentence: what the agent is doing right now. */
	nowLabel: string;
	/** When the owner's latest prompt was sent; NaN when unknown. */
	startedAt: number;
	/** Tool calls in this run that have a result. */
	stepsDone: number;
	/** The agent is waiting on a command it started (a build, a test). */
	waitingOnCommand: boolean;
};

/** Quiet time before the bar turns amber, then red. */
export const QUIET_AFTER_MS = 30_000;
export const STUCK_AFTER_MS = 90_000;
/** A command can run for minutes without being stuck, so it gets more room. */
export const COMMAND_QUIET_AFTER_MS = 120_000;
export const COMMAND_STUCK_AFTER_MS = 300_000;

/**
 * "Writing the answer" only holds while words are still arriving: the last
 * message is the assistant's own text and it changed this recently. Past that
 * the model is thinking, even if the stream handle is still open.
 */
export const STREAM_FRESH_MS = 4_000;

const trimTo = (text: string, max: number): string =>
	text.length > max ? `${text.slice(0, max - 1).trimEnd()}...` : text;

const baseName = (path: string): string =>
	path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * One plain sentence for a tool call that names what it touches: the file or
 * the command. Falls back to the step label when the input says nothing.
 */
export function describeToolCall(
	toolName: string | undefined,
	input: unknown,
	options: { waiting?: boolean } = {},
): string {
	const name = (toolName ?? "").toLowerCase();
	const plain = stepLabelForTool(toolName);
	if (name === "run_commands") {
		const command = singleCommand(input);
		if (command) {
			// Plain words, never the raw command: "Started a web server".
			const running = describeCommandPlainRunning(command);
			return options.waiting ? `${running} (still going)` : running;
		}
		return options.waiting ? "Waiting on a command" : plain;
	}
	if (name === "read_files" || name === "editor" || name === "apply_patch") {
		const paths = targetPaths(name, input);
		if (paths.length > 0) {
			const verb = name === "read_files" ? "Reading" : "Editing";
			const more = paths.length > 1 ? ` and ${paths.length - 1} more` : "";
			return `${verb} ${baseName(paths[0])}${more}`;
		}
		return plain;
	}
	if (name === "search_web" || name === "search_codebase") {
		const record = input && typeof input === "object" ? (input as Record<string, unknown>) : null;
		const q = record?.query ?? record?.queries;
		const query = Array.isArray(q) ? q[0] : q;
		if (typeof query === "string" && query.trim()) {
			return `Searching for "${trimTo(query.trim(), 50)}"`;
		}
	}
	return plain;
}

const BUSY = new Set<ChatSessionStatus | string>([
	"starting",
	"running",
	"stopping",
]);

export function isRunBusy(status: string): boolean {
	return BUSY.has(status);
}

export function deriveRunProgress(input: {
	status: string;
	messages: ChatMessage[];
	now: number;
	/** When any message last changed (the caller tracks it). */
	lastActivityAt: number;
	pendingApprovals: number;
	pendingQuestions: number;
	streaming: boolean;
	providerId?: string;
}): RunProgress | null {
	if (!isRunBusy(input.status)) return null;
	const { messages } = input;

	let last: ChatMessage | undefined;
	let runIndex = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (!last && m.role !== "status") last = m;
		if (m.role === "user" && !isMachineryUserMessage(m)) {
			runIndex = i;
			break;
		}
	}

	let stepsDone = 0;
	for (let i = runIndex + 1; i < messages.length; i++) {
		const m = messages[i];
		if (m.role === "tool" && parseToolPayload(m.content)?.result != null) {
			stepsDone++;
		}
	}

	const toolRunning =
		last?.role === "tool" && buildToolPresentation(last).inProgress;
	const toolName =
		last?.role === "tool"
			? last.meta?.toolName || parseToolPayload(last.content)?.toolName
			: undefined;
	const waitingOnCommand =
		toolRunning && (toolName ?? "").toLowerCase() === "run_commands";

	const localActive = isLocalProvider(input.providerId);
	const preFirstToken =
		!toolRunning &&
		!input.streaming &&
		(last?.role !== "assistant" || last.content.trim().length === 0);
	const quietFor = Math.max(0, input.now - input.lastActivityAt);

	let nowLabel = "Thinking";
	if (input.status === "stopping") nowLabel = "Stopping";
	else if (toolRunning) {
		const call = last && last.role === "tool" ? parseToolPayload(last.content) : null;
		nowLabel = describeToolCall(toolName, call?.input, {
			waiting: waitingOnCommand,
		});
	} else if (
		input.streaming &&
		last?.role === "assistant" &&
		last.content.trim().length > 0 &&
		input.now - input.lastActivityAt < STREAM_FRESH_MS
	) {
		nowLabel = "Writing the answer";
	} else if (localActive && preFirstToken) {
		const engine =
			input.providerId?.toLowerCase() === "strata" ? "Strata" : "LM Studio";
		nowLabel =
			quietFor < 3_000
				? `Connecting to ${engine}...`
				: "Loading model & reading prompt...";
	}

	const needsYou = input.pendingApprovals + input.pendingQuestions > 0;
	if (needsYou) nowLabel = "Waiting for your answer";

	const localQuietAt =
		input.providerId?.toLowerCase() === "strata" ? 120_000 : 60_000;
	const quietAt = waitingOnCommand
		? COMMAND_QUIET_AFTER_MS
		: localActive && preFirstToken
			? localQuietAt
			: QUIET_AFTER_MS;
	const stuckAt = waitingOnCommand
		? COMMAND_STUCK_AFTER_MS
		: localActive && preFirstToken
			? Math.max(STUCK_AFTER_MS, localQuietAt * 2)
			: STUCK_AFTER_MS;
	let light: RunLight = "working";
	if (needsYou) light = "needs-you";
	else if (input.status !== "stopping" && quietFor >= stuckAt) light = "stuck";
	else if (input.status !== "stopping" && quietFor >= quietAt) light = "quiet";

	return {
		light,
		nowLabel,
		startedAt: runIndex >= 0 ? messages[runIndex].createdAt : Number.NaN,
		stepsDone,
		waitingOnCommand,
	};
}

/**
 * The "Working for 1:20" clock. It stops while the agent waits on the owner
 * (an approval or a question), so the time shown is time the agent worked, not
 * time the owner took to answer. Pure: the caller keeps one state per run.
 */
export type WorkClock = { pausedMs: number; pausedSince: number | null };

export const NEW_WORK_CLOCK: WorkClock = { pausedMs: 0, pausedSince: null };

export function advanceWorkClock(clock: WorkClock, now: number, waiting: boolean): WorkClock {
	if (waiting && clock.pausedSince === null) return { ...clock, pausedSince: now };
	if (!waiting && clock.pausedSince !== null) {
		return { pausedMs: clock.pausedMs + Math.max(0, now - clock.pausedSince), pausedSince: null };
	}
	return clock;
}

export function workedMs(startedAt: number, now: number, clock: WorkClock): number {
	if (!Number.isFinite(startedAt)) return 0;
	const open = clock.pausedSince === null ? 0 : Math.max(0, now - clock.pausedSince);
	return Math.max(0, now - startedAt - clock.pausedMs - open);
}

export function formatElapsed(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "0:00";
	const total = Math.floor(ms / 1000);
	const s = total % 60;
	const m = Math.floor(total / 60) % 60;
	const h = Math.floor(total / 3600);
	const ss = String(s).padStart(2, "0");
	return h > 0
		? `${h}:${String(m).padStart(2, "0")}:${ss}`
		: `${m}:${ss}`;
}

export type PinnedStripTier =
	| "working"
	| "deep_work"
	| "slow_degraded"
	| "stalled"
	| "awaiting_user";

export type PinnedHairlineMode =
	| "determinate"
	| "indeterminate"
	| "paused_amber"
	| "frozen_red";

export type PinnedStripState = {
	visible: boolean;
	tier: PinnedStripTier;
	hairlineMode: PinnedHairlineMode;
	determinateRatio: number | null;
	phaseLabel: string;
	stepBadge: string | null;
	escalationReason: string | null;
	contextRing: {
		ratio: number;
		used: number;
		usableBudget: number;
		tone: "neutral" | "amber" | "red";
	} | null;
	liveTps: number | null;
	thoughtTokens: number;
	outputTokens: number;
	lastHeartbeatAgeSec: number | null;
};

export function derivePinnedStripState(input: {
	status: string;
	providerId?: string;
	modelId?: string;
	telemetry: LiveTurnTelemetry;
	plan?: Plan | null;
	messages: ChatMessage[];
	pendingApprovals: number;
	pendingQuestions: number;
	contextUsed?: number | null;
	contextWindow?: number | null;
	gpuSnapshot?: GpuMemorySnapshot | null;
	gpuBaselineSharedMb?: number | null;
	now: number;
}): PinnedStripState {
	const busy = isRunBusy(input.status);
	if (!busy) {
		return {
			visible: false,
			tier: "working",
			hairlineMode: "indeterminate",
			determinateRatio: null,
			phaseLabel: "Ready",
			stepBadge: null,
			escalationReason: null,
			contextRing: null,
			liveTps: null,
			thoughtTokens: 0,
			outputTokens: 0,
			lastHeartbeatAgeSec: null,
		};
	}

	const isLocal = isLocalProvider(input.providerId);
	const t = input.telemetry;
	const waitingOnUser = input.pendingApprovals + input.pendingQuestions > 0;
	const counts = input.plan ? planCounts(input.plan) : null;
	const stage = input.plan ? currentStage(input.plan) : null;
	const stepBadge =
		counts && counts.total > 0
			? `Step ${Math.max(1, counts.currentIndex ?? counts.done)} of ${counts.total}`
			: null;

	const lastMsg = [...input.messages].reverse().find((m) => m.role !== "status");
	const toolRunning =
		lastMsg?.role === "tool" && buildToolPresentation(lastMsg).inProgress;
	const toolName =
		lastMsg?.role === "tool"
			? lastMsg.meta?.toolName || parseToolPayload(lastMsg.content)?.toolName
			: undefined;
	const runningCommand =
		toolRunning && (toolName ?? "").toLowerCase() === "run_commands";

	const startedAt = t.turnStartedAt ?? input.now;
	const elapsedSec = Math.max(0, Math.floor((input.now - startedAt) / 1000));
	const lastEventAt = t.lastEventAt > 0 ? t.lastEventAt : startedAt;
	const quietMs = Math.max(0, input.now - lastEventAt);
	const lastHeartbeatAgeSec =
		t.lastHeartbeatAt !== null
			? Math.max(0, Math.floor((input.now - t.lastHeartbeatAt) / 1000))
			: null;

	let phaseLabel = "Starting run";
	if (input.status === "stopping") {
		phaseLabel = "Stopping";
	} else if (waitingOnUser) {
		phaseLabel = "Waiting for your approval";
	} else if (toolRunning) {
		if (t.mcpProgress?.message) {
			phaseLabel = trimTo(t.mcpProgress.message, 48);
		} else {
			const call =
				lastMsg && lastMsg.role === "tool"
					? parseToolPayload(lastMsg.content)
					: null;
			phaseLabel = `${describeToolCall(toolName, call?.input, {
				waiting: runningCommand,
			})}${elapsedSec >= 3 ? ` · ${elapsedSec}s` : ""}`;
		}
	} else if (t.phase === "streaming" && t.outputChars > 0) {
		phaseLabel =
			t.rollingTps !== null
				? `Writing reply · ${Math.round(t.rollingTps)} tok/s`
				: "Writing reply";
	} else if (t.phase === "thinking") {
		const thoughtsPart =
			t.reasoningTokens >= 20 ? ` (${t.reasoningTokens} thoughts)` : "";
		phaseLabel = `Thinking privately · ${elapsedSec}s${thoughtsPart}`;
	} else if (t.lastHeartbeatSource === "openrouter" && !isLocal) {
		phaseLabel = `Waiting on cloud model (connected)${elapsedSec >= 3 ? ` · ${elapsedSec}s` : ""}`;
	} else if (isLocal) {
		phaseLabel =
			elapsedSec < 3
				? "Connecting to local model"
				: `Loading model & reading prompt · ${elapsedSec}s`;
	} else if (stage) {
		phaseLabel = shortLabel(stage.label, 48, 8);
	} else {
		phaseLabel =
			elapsedSec >= 3
				? `Waiting on cloud model · ${elapsedSec}s`
				: "Starting run";
	}

	const gpuSpillover = Boolean(
		isLocal &&
			input.gpuSnapshot?.available &&
			input.gpuSnapshot.dedicated_budget_mb > 0 &&
			input.gpuSnapshot.dedicated_used_mb >=
				input.gpuSnapshot.dedicated_budget_mb * 0.9 &&
			input.gpuBaselineSharedMb !== null &&
			input.gpuBaselineSharedMb !== undefined &&
			input.gpuSnapshot.shared_used_mb - input.gpuBaselineSharedMb >= 512,
	);
	const slowCrawl = Boolean(
		isLocal &&
			t.rollingTps !== null &&
			t.rollingTps < 15 &&
			t.slowBurstMs >= 5_000 &&
			t.burstTokens >= 20,
	);

	const isColdLoad =
		isLocal &&
		!toolRunning &&
		t.phase !== "streaming" &&
		t.phase !== "thinking" &&
		t.outputChars === 0 &&
		t.reasoningChars === 0;
	const amberAt = runningCommand ? 30_000 : isColdLoad ? 20_000 : 12_000;
	const redAt = runningCommand ? 300_000 : isColdLoad ? 45_000 : 30_000;

	let tier: PinnedStripTier = elapsedSec >= 3 ? "deep_work" : "working";
	let escalationReason: string | null = null;

	if (waitingOnUser) {
		tier = "awaiting_user";
	} else if (input.status !== "stopping") {
		if (quietMs >= redAt) {
			tier = "stalled";
			escalationReason = isLocal
				? `No response for ${Math.floor(quietMs / 1000)}s — local model may be stuck.`
				: `No response from cloud provider for ${Math.floor(quietMs / 1000)}s.`;
		} else if (gpuSpillover) {
			tier = "slow_degraded";
			const tpsNote = t.rollingTps !== null ? ` (${Math.round(t.rollingTps)} tok/s)` : "";
			escalationReason = `Running slowly — spilling into system RAM${tpsNote}.`;
		} else if (slowCrawl) {
			tier = "slow_degraded";
			escalationReason = `Running slowly (${Math.round(t.rollingTps ?? 0)} tok/s) — cloud will be much faster.`;
		} else if (quietMs >= amberAt) {
			tier = "slow_degraded";
			escalationReason = runningCommand
				? "Command is still running with no new output yet."
				: isColdLoad
					? "Local model is still loading into graphics memory."
					: "Taking longer than usual — no new tokens yet.";
		}
	}

	let determinateRatio: number | null = null;
	if (
		t.mcpProgress &&
		typeof t.mcpProgress.total === "number" &&
		t.mcpProgress.total > 0
	) {
		determinateRatio = Math.min(
			1,
			Math.max(0, t.mcpProgress.progress / t.mcpProgress.total),
		);
	} else if (counts && counts.total > 0) {
		determinateRatio = Math.min(1, Math.max(0, counts.done / counts.total));
	}

	let hairlineMode: PinnedHairlineMode =
		determinateRatio !== null ? "determinate" : "indeterminate";
	if (tier === "stalled") hairlineMode = "frozen_red";
	else if (tier === "slow_degraded" || tier === "awaiting_user") {
		hairlineMode = "paused_amber";
	}

	let contextRing: PinnedStripState["contextRing"] = null;
	if (
		typeof input.contextWindow === "number" &&
		input.contextWindow > 0 &&
		typeof input.contextUsed === "number" &&
		input.contextUsed >= 0
	) {
		const usableBudget = isLocal
			? Math.max(1, input.contextWindow - 4_096)
			: input.contextWindow;
		const ratio = Math.min(1, Math.max(0, input.contextUsed / usableBudget));
		contextRing = {
			ratio,
			used: input.contextUsed,
			usableBudget,
			tone: ratio >= 0.85 ? "red" : ratio >= 0.7 ? "amber" : "neutral",
		};
	}

	return {
		visible: true,
		tier,
		hairlineMode,
		determinateRatio,
		phaseLabel,
		stepBadge,
		escalationReason,
		contextRing,
		liveTps: t.rollingTps,
		thoughtTokens: t.reasoningTokens,
		outputTokens: t.outputTokens,
		lastHeartbeatAgeSec,
	};
}
