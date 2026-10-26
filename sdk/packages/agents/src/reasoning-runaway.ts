/**
 * Rogue Agent: notice a model request that keeps thinking with nothing to show.
 *
 * Reasoning models can burn their whole output budget on hidden thinking and
 * return nothing (Kilo issue #10558: $3.37 for no result). This watch only
 * DECIDES when to say so; it never aborts or retries. The agent loop turns its
 * decisions into `reasoning_runaway` status notices.
 *
 * Token counts are only ever the provider's own usage numbers for this
 * request. Many providers (OpenRouter included) report usage only in the last
 * chunk, so mid-stream the count is usually unknown and the time threshold is
 * what fires. Nothing is estimated from reasoning text.
 */

/** Reasoning tokens in one request, with no visible output, before we say so. */
export const REASONING_RUNAWAY_TOKEN_THRESHOLD = 6_000;
/** Time in one request, with reasoning and no visible output, before we say so. */
export const REASONING_RUNAWAY_MS = 90_000;

export interface ReasoningRunawayReport {
	/** Time since the request was sent. */
	elapsedMs: number;
	/** Provider-reported reasoning tokens for this request, when known. */
	reasoningTokens?: number;
}

export interface ReasoningRunawayInput {
	elapsedMs: number;
	sawReasoning: boolean;
	sawOutput: boolean;
	reasoningTokens?: number;
}

/** Pure threshold check. */
export function isReasoningRunaway(input: ReasoningRunawayInput): boolean {
	if (input.sawOutput) return false;
	const tokens = input.reasoningTokens ?? 0;
	if (!input.sawReasoning && tokens <= 0) return false;
	return (
		input.elapsedMs >= REASONING_RUNAWAY_MS ||
		tokens > REASONING_RUNAWAY_TOKEN_THRESHOLD
	);
}

/**
 * Per-request state. `check` returns a report the first time the request
 * crosses a threshold, and again only when the known token count changes.
 * `noteOutput` returns true once if a notice is showing and must be cleared.
 */
export class ReasoningRunawayWatch {
	private sawReasoning = false;
	private sawOutput = false;
	private reasoningTokens?: number;
	private flagged = false;
	private reportedTokens?: number;
	private cleared = false;

	constructor(private readonly startedAt: number) {}

	get isFlagged(): boolean {
		return this.flagged && !this.cleared;
	}

	noteReasoning(): void {
		this.sawReasoning = true;
	}

	noteReasoningTokens(tokens: number | undefined): void {
		if (typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0) {
			this.reasoningTokens = Math.trunc(tokens);
		}
	}

	/** Visible text or a tool call started. True when a shown notice must clear. */
	noteOutput(): boolean {
		this.sawOutput = true;
		return this.finish();
	}

	/** The request ended. True when a shown notice must clear. */
	finish(): boolean {
		if (!this.flagged || this.cleared) return false;
		this.cleared = true;
		return true;
	}

	check(now: number): ReasoningRunawayReport | undefined {
		if (this.cleared) return undefined;
		const elapsedMs = Math.max(0, now - this.startedAt);
		if (this.flagged) {
			if (
				this.reasoningTokens === undefined ||
				this.reasoningTokens === this.reportedTokens
			) {
				return undefined;
			}
		} else if (
			!isReasoningRunaway({
				elapsedMs,
				sawReasoning: this.sawReasoning,
				sawOutput: this.sawOutput,
				reasoningTokens: this.reasoningTokens,
			})
		) {
			return undefined;
		}
		this.flagged = true;
		this.reportedTokens = this.reasoningTokens;
		return {
			elapsedMs,
			...(this.reasoningTokens !== undefined
				? { reasoningTokens: this.reasoningTokens }
				: {}),
		};
	}
}
