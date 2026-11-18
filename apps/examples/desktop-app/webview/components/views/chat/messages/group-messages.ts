import type { AgentMessageRole } from "@cline/ui/components/agent-chat";
import type { ChatMessage } from "@/lib/chat-schema";
import { isPlanToolName } from "@/lib/plan-state";
import { appNotePromptKind } from "@/lib/routing/handoff";
import { sumTurnUsage, type TurnUsage } from "@/lib/turn-usage";
import { buildToolPresentation, parseToolPayload } from "./tool-summaries";

export type ChatRenderItem =
	| {
			type: "message";
			agentRole: AgentMessageRole;
			message: ChatMessage;
			reasoningMessages: ChatMessage[];
	  }
	| { type: "tools"; messages: ChatMessage[] }
	| {
			type: "work";
			/** Stable per-run key: the id of the first collapsed message. */
			id: string;
			items: ChatRenderItem[];
			durationMilliseconds?: number;
			toolCallCount: number;
			/** The run's cost and tokens, including its answer row. */
			usage?: TurnUsage;
	  }
	| {
			type: "run";
			/**
			 * A run's working rows while they are still visible (live stream or a
			 * tail that never collapsed): rendered as one tightly spaced group so
			 * thinking traces and tool calls share the same rhythm, and so rows
			 * keep their exact position when the run later folds into `work`.
			 */
			id: string;
			items: ChatRenderItem[];
	  };

/**
 * Runtime steering notes injected into the conversation as user-role
 * messages (completion-tool reminders, team-obligation nudges). They are
 * machinery talking to the model, not the person talking, so the transcript
 * renders them as subtle system rows and folds them into the run's working
 * span instead of showing user bubbles.
 */
export function isSystemSteeringMessage(message: ChatMessage): boolean {
	return (
		message.role === "user" &&
		// Injected reminders carry userRunSpan 0 (they are not user turns);
		// requiring it keeps a person's genuine prompt that happens to start
		// with "[SYSTEM]" visible and turn-counted.
		message.meta?.userRunSpan === 0 &&
		message.content.trimStart().startsWith("[SYSTEM]")
	);
}

/**
 * The app's own notes that travel as user turns (a handoff note to the next
 * model, the retry resend after a temporary provider error). The person did
 * not write them, so they render as one-line system notes, never open a new
 * turn, and never anchor the scroll or the outline (LIVE_APP_TESTS_7 new
 * bugs 5 and 7).
 */
export function appNoteKind(message: ChatMessage): "handoff" | "retry" | null {
	if (message.role !== "user") return null;
	return appNotePromptKind(message.content);
}

/** Steering notes and app notes: user-role rows the person did not write. */
export function isMachineryUserMessage(message: ChatMessage): boolean {
	return isSystemSteeringMessage(message) || appNoteKind(message) !== null;
}

/**
 * Error rows a later answer recovered from: an assistant message with text
 * comes after them before the next user turn. They are shown muted instead
 * of as a red failure box once the automatic retry succeeded.
 */
export function recoveredErrorIds(messages: ChatMessage[]): Set<string> {
	const recovered = new Set<string>();
	let answeredLater = false;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role === "assistant" && message.content.trim()) {
			answeredLater = true;
		} else if (message.role === "user" && !isMachineryUserMessage(message)) {
			answeredLater = false;
		} else if (message.role === "error" && answeredLater) {
			recovered.add(message.id);
		}
	}
	return recovered;
}

export function hasMessageReasoning(message: ChatMessage): boolean {
	return Boolean(message.reasoning?.trim() || message.reasoningRedacted);
}

export function isReasoningOnlyAssistantMessage(message: ChatMessage): boolean {
	return (
		message.role === "assistant" &&
		hasMessageReasoning(message) &&
		!message.content.trim() &&
		!message.images?.length
	);
}

export function buildPreviousTimestampMap(
	messages: ChatMessage[],
): Map<ChatMessage, number | undefined> {
	const previousTimestampByMessage = new Map<ChatMessage, number | undefined>();
	let previousTimestamp: number | undefined;

	for (const message of messages) {
		previousTimestampByMessage.set(message, previousTimestamp);
		if (Number.isFinite(message.createdAt)) {
			previousTimestamp = message.createdAt;
		}
	}

	return previousTimestampByMessage;
}

export function buildUserRunCountMap(
	messages: ChatMessage[],
): Map<ChatMessage, number> {
	const runCountByMessage = new Map<ChatMessage, number>();
	let lastRunCount = 0;

	for (const message of messages) {
		const userRunSpan =
			message.meta?.userRunSpan ??
			(message.role === "user" && !isMachineryUserMessage(message) ? 1 : 0);
		const storedRunCount =
			message.meta?.runCount ?? message.meta?.checkpoint?.runCount;
		if (storedRunCount !== undefined) {
			lastRunCount = Math.max(lastRunCount, storedRunCount);
			if (message.role === "user" && userRunSpan === 1) {
				runCountByMessage.set(message, storedRunCount);
			}
			continue;
		}
		lastRunCount += userRunSpan;
		if (message.role === "user" && userRunSpan === 1) {
			runCountByMessage.set(message, lastRunCount);
		}
	}

	return runCountByMessage;
}

export function getThoughtDurationMilliseconds(
	previousTimestamp: number | undefined,
	thinkingTimestamp: number,
): number | undefined {
	if (
		previousTimestamp === undefined ||
		!Number.isFinite(previousTimestamp) ||
		!Number.isFinite(thinkingTimestamp) ||
		thinkingTimestamp < previousTimestamp
	) {
		return undefined;
	}

	return thinkingTimestamp - previousTimestamp;
}

export { formatThoughtLabel } from "@cline/ui/components/agent-chat";

export type CollapseWorkOptions = {
	/**
	 * Whether the run after the last user message may collapse too. Pass true
	 * only once the session stopped running — the live run must keep rendering
	 * its rows as they stream in.
	 */
	collapseTrailingRun: boolean;
};

/**
 * Working rows collapse, deliverables stay: tool groups plus assistant
 * narration/thinking that carries no images or media. An assistant message
 * with attachments is a deliverable and acts as a span boundary instead.
 */
function isCollapsibleWorkItem(item: ChatRenderItem): boolean {
	if (item.type === "tools") return true;
	if (item.type !== "message") return false;
	if (isMachineryUserMessage(item.message)) return true;
	return (
		item.message.role === "assistant" &&
		!item.message.images?.length &&
		!item.message.media?.length
	);
}

function firstTimestamp(item: ChatRenderItem): number | undefined {
	if (item.type === "tools") return item.messages[0]?.createdAt;
	if (item.type === "message") {
		return (item.reasoningMessages[0] ?? item.message).createdAt;
	}
	return undefined;
}

function lastTimestamp(item: ChatRenderItem): number | undefined {
	if (item.type === "tools") return item.messages.at(-1)?.createdAt;
	if (item.type === "message") return item.message.createdAt;
	return undefined;
}

function maxFiniteTimestamp(
	...values: Array<number | undefined>
): number | undefined {
	let max: number | undefined;
	for (const value of values) {
		if (value === undefined || !Number.isFinite(value)) continue;
		if (max === undefined || value > max) {
			max = value;
		}
	}
	return max;
}

/**
 * A `submit_and_exit` call carries the run's final report (scheduled tasks
 * end with it), so a run that ends on one treats that row as its deliverable
 * — it must stay visible when the working rows fold into a work summary.
 */
function isSubmitAndExitMessage(message: ChatMessage): boolean {
	if (message.role !== "tool") return false;
	const toolName =
		message.meta?.toolName || parseToolPayload(message.content)?.toolName;
	return toolName?.toLowerCase() === "submit_and_exit";
}

/** Every message row in the items, reasoning rows included. */
function* itemMessages(items: ChatRenderItem[]): Generator<ChatMessage> {
	for (const item of items) {
		if (item.type === "tools") yield* item.messages;
		else if (item.type === "message") {
			yield* item.reasoningMessages;
			yield item.message;
		} else yield* itemMessages(item.items);
	}
}

function firstMessageId(item: ChatRenderItem): string | undefined {
	if (item.type === "tools") return item.messages[0]?.id;
	if (item.type === "message") {
		return (item.reasoningMessages[0] ?? item.message).id;
	}
	return item.id;
}

/**
 * Folds each finished run's working rows (tool calls, thinking traces,
 * intermediate narration) into a single expandable `work` item, keeping the
 * run's final answer — the assistant text or submit_and_exit report the run
 * ended on — visible after it.
 * Working rows that stay visible (live stream, tool-less runs, tails that
 * never produced an answer) are grouped into a `run` item instead, so they
 * share one tight rhythm and hold their position when the collapse happens.
 */
export function collapseCompletedWork(
	items: ChatRenderItem[],
	{ collapseTrailingRun }: CollapseWorkOptions,
): ChatRenderItem[] {
	let lastUserIndex = -1;
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (
			item.type === "message" &&
			item.message.role === "user" &&
			!isMachineryUserMessage(item.message)
		) {
			lastUserIndex = index;
			break;
		}
	}

	const out: ChatRenderItem[] = [];
	let span: ChatRenderItem[] = [];
	// When the span directly follows a user message, "Worked for" counts from
	// that message so the label reflects the whole run, not just row deltas.
	let runStartTimestamp: number | undefined;

	const flushSpan = (nextIndex: number) => {
		if (span.length === 0) return;
		// "Done" means the run ended on its deliverable: assistant text not
		// followed by more tool calls, or a submit_and_exit call carrying the
		// run's final report. That item is the run's answer and stays visible
		// below the summary.
		const last = span.at(-1);
		let answer: ChatRenderItem | undefined;
		let workRows = span;
		if (
			last?.type === "message" &&
			last.message.role === "assistant" &&
			last.message.content.trim()
		) {
			answer = last;
			workRows = span.slice(0, -1);
		} else if (last?.type === "tools") {
			const lastToolMessage = last.messages.at(-1);
			if (lastToolMessage && isSubmitAndExitMessage(lastToolMessage)) {
				answer = { type: "tools", messages: [lastToolMessage] };
				workRows =
					last.messages.length > 1
						? [
								...span.slice(0, -1),
								{ type: "tools", messages: last.messages.slice(0, -1) },
							]
						: span.slice(0, -1);
			}
		}
		// A span is settled once a later user message exists. The trailing span
		// settles only when the session stopped running AND the run actually
		// ended on an answer — a cancelled or failed tail keeps its rows
		// visible so the user can see where the run stopped.
		const complete =
			nextIndex <= lastUserIndex ||
			(collapseTrailingRun && answer !== undefined);
		const collapsed = complete && answer ? workRows : span;
		const toolCallCount = collapsed.reduce(
			(count, item) =>
				item.type === "tools" ? count + item.messages.length : count,
			0,
		);
		const firstCollapsed = collapsed[0];
		if (!complete || toolCallCount === 0 || firstCollapsed === undefined) {
			// Not collapsed: group the working rows (everything but a trailing
			// answer-looking message) so they render with the tight in-run
			// rhythm instead of full transcript spacing. Pure prose spans have
			// no tool work to group and keep normal spacing. A trailing submit
			// row stays inside the group here — it only pops out once the run
			// actually collapses.
			const messageAnswer = answer?.type === "message" ? answer : undefined;
			const body = messageAnswer ? span.slice(0, -1) : span;
			const firstBody = body[0];
			const hasToolWork = body.some((item) => item.type === "tools");
			if (body.length >= 2 && hasToolWork && firstBody !== undefined) {
				out.push({
					type: "run",
					id: firstMessageId(firstBody) ?? "run",
					items: body,
				});
				if (messageAnswer) {
					out.push(messageAnswer);
				}
			} else {
				out.push(...span);
			}
		} else {
			const startTimestamp =
				runStartTimestamp ?? firstTimestamp(firstCollapsed);
			const lastCollapsed = collapsed[collapsed.length - 1];
			// The work span ends where the run's answer begins — anchored on the
			// answer row's own timestamp, not its earliest attached reasoning
			// row: canonical history projects a thinking-only message that
			// issued a tool call as a reasoning row stamped before the tool
			// executed, and that row rides on the answer's reasoningMessages,
			// which would exclude the entire tool execution from "Worked for".
			// Clamping to the last collapsed row keeps a fallback answer bubble
			// minted with an early synthetic timestamp from shrinking the
			// duration below the work the run demonstrably performed.
			const endTimestamp = maxFiniteTimestamp(
				answer ? lastTimestamp(answer) : undefined,
				lastTimestamp(lastCollapsed),
			);
			const durationMilliseconds =
				startTimestamp !== undefined &&
				endTimestamp !== undefined &&
				Number.isFinite(startTimestamp) &&
				Number.isFinite(endTimestamp) &&
				endTimestamp >= startTimestamp
					? endTimestamp - startTimestamp
					: undefined;
			// A live turn books its whole usage on the answer row, so the
			// answer counts toward the run it closes.
			const usage = sumTurnUsage(
				itemMessages(answer ? [...collapsed, answer] : collapsed),
			);
			out.push({
				type: "work",
				id: firstMessageId(firstCollapsed) ?? "work",
				items: collapsed,
				durationMilliseconds,
				toolCallCount,
				...(usage ? { usage } : {}),
			});
			if (answer) {
				out.push(answer);
			}
		}
		span = [];
	};

	for (let index = 0; index < items.length; index++) {
		const item = items[index];
		if (isCollapsibleWorkItem(item)) {
			span.push(item);
			continue;
		}
		flushSpan(index);
		out.push(item);
		runStartTimestamp =
			item.type === "message" && item.message.role === "user"
				? item.message.createdAt
				: undefined;
	}
	flushSpan(items.length);
	return out;
}

/**
 * set_plan and update_stage are bookkeeping for the stage list, which the
 * pinned bar draws from the saved messages. They never show as transcript rows
 * and never count as steps.
 */
export function isPlanToolMessage(message: ChatMessage): boolean {
	if (message.role !== "tool") return false;
	return isPlanToolName(
		message.meta?.toolName || parseToolPayload(message.content)?.toolName,
	);
}

/** A finished tool call that failed or was declined; it stays visible. */
export function isFailedToolMessage(message: ChatMessage): boolean {
	if (message.role !== "tool") return false;
	const { payload, summary, inProgress } = buildToolPresentation(message);
	if (inProgress) return false;
	return Boolean(payload?.isError) || summary.failed === true;
}

/**
 * A step whose result the person should see without opening anything. Only the
 * memory step today: "Remembered: ... Undo" is a promise that must stay visible.
 */
function isAlwaysShownTool(message: ChatMessage): boolean {
	if (message.role !== "tool") return false;
	const name = message.meta?.toolName || parseToolPayload(message.content)?.toolName;
	return name?.toLowerCase() === "remember";
}

/**
 * Splits a folded run's rows into the routine ones (successful steps, which go
 * inside the "Worked for" block), the failures that are still a problem
 * (`failed`, shown outside the block), and the failures a later step got past
 * (`recovered`, shown as one quiet grey line). A failure counts as recovered
 * when any tool call after it in the same run worked, because the agent moved
 * on. A failure with nothing working after it is still a problem.
 */
export function splitFailedWork(items: ChatRenderItem[]): {
	routine: ChatRenderItem[];
	failed: ChatMessage[];
	recovered: ChatMessage[];
	continued: ChatMessage[];
	/** Steps that must sit in the main transcript, never in the closed block (wave 23). */
	shown: ChatMessage[];
} {
	const routine: ChatRenderItem[] = [];
	const shown: ChatMessage[] = [];
	const bad: ChatMessage[] = [];
	const goodAt = new Map<string, number>();
	let order = 0;
	const position = new Map<ChatMessage, number>();
	for (const item of items) {
		if (item.type !== "tools") {
			routine.push(item);
			continue;
		}
		const ok: ChatMessage[] = [];
		for (const message of item.messages) {
			position.set(message, order++);
			if (isFailedToolMessage(message)) bad.push(message);
			else if (isAlwaysShownTool(message)) shown.push(message);
			else {
				ok.push(message);
				goodAt.set(operationKey(message), position.get(message) ?? 0);
			}
		}
		if (ok.length > 0) routine.push({ ...item, messages: ok });
	}
	const failed: ChatMessage[] = [];
	const recovered: ChatMessage[] = [];
	const continued: ChatMessage[] = [];
	const lastGoodOverall = Math.max(-1, ...goodAt.values());
	for (const message of bad) {
		const at = position.get(message) ?? 0;
		if ((goodAt.get(operationKey(message)) ?? -1) > at) recovered.push(message);
		else if (lastGoodOverall > at) continued.push(message);
		else failed.push(message);
	}
	return { routine, failed, recovered, continued, shown };
}

/**
 * What a tool call was aimed at: the tool plus its file, files or commands.
 * A later success counts as a retry only when this matches the failure.
 */
function operationKey(message: ChatMessage): string {
	const payload = parseToolPayload(message.content);
	const name = message.meta?.toolName || payload?.toolName || "";
	const input = (payload?.input ?? {}) as Record<string, unknown>;
	const target =
		input.path ?? input.paths ?? input.commands ?? input.command ?? input.url ?? input;
	let text: string;
	try {
		text = JSON.stringify(target);
	} catch {
		text = String(target);
	}
	return `${name} ${text}`;
}

/** How many of a live run's newest steps stay in view; older ones fold. */
export const LIVE_RECENT_STEPS = 3;

/**
 * A live run's rows split for a calm view: the newest `keep` tool steps (and
 * any narration after the fold point) stay visible, and everything older folds
 * under "N earlier steps". Failures, declined and recovered steps and memory
 * notes never fold; they come back as `failed`, `continued`, `recovered` and
 * `shown`, exactly like a finished run (`splitFailedWork`). Older narration
 * folds with the steps, as it does once the run finishes, so the live view and
 * the finished block agree.
 */
export function splitLiveRun(
	items: ChatRenderItem[],
	keep: number = LIVE_RECENT_STEPS,
): {
	earlier: ChatRenderItem[];
	earlierStepCount: number;
	failed: ChatMessage[];
	recovered: ChatMessage[];
	continued: ChatMessage[];
	shown: ChatMessage[];
	recent: ChatRenderItem[];
} {
	const units: ChatRenderItem[] = [];
	for (const item of items) {
		if (item.type === "tools") {
			for (const message of item.messages) {
				units.push({ type: "tools", messages: [message] });
			}
		} else {
			units.push(item);
		}
	}
	const stepAt: number[] = [];
	units.forEach((unit, index) => {
		if (unit.type === "tools" && !isPlanToolMessage(unit.messages[0])) {
			stepAt.push(index);
		}
	});
	const none = {
		earlier: [] as ChatRenderItem[],
		earlierStepCount: 0,
		failed: [] as ChatMessage[],
		recovered: [] as ChatMessage[],
		continued: [] as ChatMessage[],
		shown: [] as ChatMessage[],
	};
	if (stepAt.length <= keep) return { ...none, recent: items };
	const boundary = stepAt[stepAt.length - keep];
	const recent: ChatRenderItem[] = [];
	for (const unit of units.slice(boundary)) {
		const last = recent.at(-1);
		if (unit.type === "tools" && last?.type === "tools") {
			recent[recent.length - 1] = {
				type: "tools",
				messages: [...last.messages, ...unit.messages],
			};
		} else {
			recent.push(unit);
		}
	}
	const split = splitFailedWork(units.slice(0, boundary));
	return {
		earlier: split.routine,
		earlierStepCount: countToolMessages(split.routine),
		failed: split.failed,
		recovered: split.recovered,
		continued: split.continued,
		shown: split.shown,
		recent,
	};
}

export function countToolMessages(items: ChatRenderItem[]): number {
	return items.reduce(
		(count, item) => (item.type === "tools" ? count + item.messages.length : count),
		0,
	);
}

export function groupChatMessages(messages: ChatMessage[]): ChatRenderItem[] {
	const items: ChatRenderItem[] = [];
	let pendingReasoningMessages: ChatMessage[] = [];

	const pushMessage = (
		message: ChatMessage,
		agentRole: AgentMessageRole,
		reasoningMessages = hasMessageReasoning(message) ? [message] : [],
	) => {
		items.push({
			type: "message",
			agentRole,
			message,
			reasoningMessages,
		});
	};

	const flushPendingReasoning = () => {
		const message = pendingReasoningMessages.at(-1);
		if (!message) {
			return;
		}
		pushMessage(message, "assistant", pendingReasoningMessages);
		pendingReasoningMessages = [];
	};

	for (const message of messages) {
		if (isPlanToolMessage(message)) continue;
		if (isReasoningOnlyAssistantMessage(message)) {
			pendingReasoningMessages.push(message);
			continue;
		}

		if (message.role === "assistant" && pendingReasoningMessages.length > 0) {
			const reasoningMessages = hasMessageReasoning(message)
				? [...pendingReasoningMessages, message]
				: pendingReasoningMessages;
			pushMessage(message, "assistant", reasoningMessages);
			pendingReasoningMessages = [];
			continue;
		}

		flushPendingReasoning();
		const previous = items.at(-1);
		if (message.role === "tool") {
			if (previous?.type === "tools") {
				previous.messages.push(message);
			} else {
				items.push({ type: "tools", messages: [message] });
			}
			continue;
		}
		pushMessage(message, message.role);
	}
	flushPendingReasoning();
	return items;
}
