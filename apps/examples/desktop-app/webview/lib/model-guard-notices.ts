/**
 * Rogue Agent build 19: two runtime notices about a model misbehaving.
 *
 * - `plain_text_tool_call`: the model wrote a tool call as text instead of
 *   running it. The runtime already sent its one corrective follow-up; the
 *   transcript gets a plain status line saying what happened.
 * - `reasoning_runaway`: one model request has been thinking past the
 *   threshold with no visible output. `phase: "started"` (sent again when the
 *   provider reports a new token count), `"finished"` once output starts or
 *   the request ends. The run strip counts the seconds up live.
 *
 * Only numbers the runtime sent are shown; with no token count the copy says
 * seconds only.
 */

export const PLAIN_TEXT_TOOL_CALL_STATUS =
	"The model wrote a tool call as text instead of running it.";

/** True when a core log chunk's metadata is the plain-text tool-call notice. */
export function isPlainTextToolCallNotice(metadata: unknown): boolean {
	return (
		!!metadata &&
		typeof metadata === "object" &&
		(metadata as Record<string, unknown>).kind === "plain_text_tool_call"
	);
}

/**
 * Rogue Agent build 23: the plain-text status line is shown live only; it is
 * never saved with the transcript. At turn end the chat is replaced by the
 * saved transcript, which wiped the line (measured live in Build 23: the
 * notice reached the webview, then was gone after the turn). Put the live
 * lines back into the saved transcript at their place in time. History order
 * is kept as is.
 */
const SAME_NOTICE_WINDOW_MS = 120_000;

export function keepLiveGuardNotices<
	T extends { id: string; createdAt: number; meta?: { messageKind?: string } },
>(live: readonly T[], history: readonly T[]): T[] {
	// Build 24: the saved transcript now carries its own guard line (rebuilt
	// from the saved nudge). A live line near a saved one is the same event.
	const saved = history.filter(
		(entry) => entry.meta?.messageKind === "plain_text_tool_call",
	);
	const notices = live.filter(
		(message) =>
			message.meta?.messageKind === "plain_text_tool_call" &&
			!history.some((entry) => entry.id === message.id) &&
			!saved.some(
				(entry) =>
					Math.abs(entry.createdAt - message.createdAt) <= SAME_NOTICE_WINDOW_MS,
			),
	);
	if (notices.length === 0) return [...history];
	const out = [...history];
	for (const notice of notices) {
		const at = out.findIndex((entry) => entry.createdAt > notice.createdAt);
		if (at < 0) out.push(notice);
		else out.splice(at, 0, notice);
	}
	return out;
}

export type ReasoningRunawayNotice =
	| { phase: "finished" }
	| {
			phase: "started";
			/** Time the request had run when the runtime sent this. */
			elapsedMs: number;
			/** Provider-reported reasoning tokens for the request, when known. */
			reasoningTokens?: number;
	  };

/** A shown runaway notice with its receive time, for the live count-up. */
export type ReasoningRunawayLive = {
	notice: Extract<ReasoningRunawayNotice, { phase: "started" }>;
	/** Date.now() when the notice arrived. */
	receivedAt: number;
	/** The static activity label set for it (its first frame). */
	label: string;
};

/** The runaway notice in a core log chunk's metadata, or null. */
export function readReasoningRunaway(
	metadata: unknown,
): ReasoningRunawayNotice | null {
	if (!metadata || typeof metadata !== "object") return null;
	const record = metadata as Record<string, unknown>;
	if (record.kind !== "reasoning_runaway") return null;
	if (record.phase === "finished") return { phase: "finished" };
	if (record.phase !== "started") return null;
	const elapsedMs =
		typeof record.elapsedMs === "number" &&
		Number.isFinite(record.elapsedMs) &&
		record.elapsedMs >= 0
			? record.elapsedMs
			: 0;
	const tokens = record.reasoningTokens;
	return {
		phase: "started",
		elapsedMs,
		...(typeof tokens === "number" && Number.isInteger(tokens) && tokens > 0
			? { reasoningTokens: tokens }
			: {}),
	};
}

/** Whole seconds the request has been thinking, `sinceReceivedMs` after the notice. */
export function reasoningRunawaySeconds(
	notice: Extract<ReasoningRunawayNotice, { phase: "started" }>,
	sinceReceivedMs: number,
): number {
	return Math.floor((notice.elapsedMs + Math.max(0, sinceReceivedMs)) / 1000);
}

/** Run strip detail for a runaway notice, `sinceReceivedMs` after it arrived. */
export function describeReasoningRunaway(
	notice: Extract<ReasoningRunawayNotice, { phase: "started" }>,
	sinceReceivedMs = 0,
): string {
	const seconds = reasoningRunawaySeconds(notice, sinceReceivedMs);
	const tokens =
		notice.reasoningTokens !== undefined
			? `, ${notice.reasoningTokens.toLocaleString("en-US")} reasoning tokens`
			: "";
	return `Still thinking: ${seconds} seconds${tokens}, no output yet. Stop it any time.`;
}
