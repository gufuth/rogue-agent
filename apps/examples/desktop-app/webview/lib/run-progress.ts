import type { ChatMessage, ChatSessionStatus } from "@/lib/chat-schema";
import { isMachineryUserMessage } from "@/components/views/chat/messages/group-messages";
import {
	buildToolPresentation,
	parseToolPayload,
} from "@/components/views/chat/messages/tool-summaries";
import { describeCommandPlainRunning } from "@/lib/command-plain";
import { isLocalProvider } from "@/lib/local-providers";
import { isPlanToolName } from "@/lib/plan-state";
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
