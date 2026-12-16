/**
 * Cross-turn structural doom-loop detector for local and cloud agent runs.
 * Compares per-turn tool-call batches across turns (ignoring text/reasoning
 * parts) to catch exact 3-peats and A -> B -> A -> B oscillation cycles.
 */

export type ToolLoopBreakKind = "exact_repeat" | "oscillation";

export function canonicalizeToolArgs(input: unknown): string {
	if (input === null || input === undefined) return "null";
	if (typeof input !== "object") return JSON.stringify(input);
	if (Array.isArray(input)) {
		return `[${input.map((item) => canonicalizeToolArgs(item)).join(",")}]`;
	}
	const record = input as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	return `{${keys
		.map((k) => `${JSON.stringify(k)}:${canonicalizeToolArgs(record[k])}`)
		.join(",")}}`;
}

export class ToolLoopGuard {
	private readonly turnHistory: string[] = [];
	private consecutiveBlocks = 0;

	reset(): void {
		this.turnHistory.length = 0;
		this.consecutiveBlocks = 0;
	}

	/**
	 * Records a turn's tool-call batch and returns a break reason if a
	 * cross-turn structural doom loop is detected. Blocked turns are not
	 * committed to history so a valid recovery call does not self-escalate.
	 */
	recordTurn(
		calls: ReadonlyArray<{ toolName: string; input: unknown }>,
	): { kind: ToolLoopBreakKind; toolName: string; consecutiveBlocks: number } | undefined {
		if (calls.length === 0) {
			this.consecutiveBlocks = 0;
			return undefined;
		}
		const turnSig = calls
			.map((c) => `${c.toolName}::${canonicalizeToolArgs(c.input)}`)
			.join("||");
		const candidate = [...this.turnHistory, turnSig];
		const n = candidate.length;
		const lastToolName = calls[calls.length - 1]!.toolName;

		// 1. Exact 3-peat across 3 consecutive turns: X, X, X
		if (
			n >= 3 &&
			candidate[n - 1] === candidate[n - 2] &&
			candidate[n - 2] === candidate[n - 3]
		) {
			this.consecutiveBlocks += 1;
			return {
				kind: "exact_repeat",
				toolName: lastToolName,
				consecutiveBlocks: this.consecutiveBlocks,
			};
		}

		// 2. 2-step oscillation cycle across 4 consecutive turns: A, B, A, B (A !== B)
		if (
			n >= 4 &&
			candidate[n - 1] === candidate[n - 3] &&
			candidate[n - 2] === candidate[n - 4] &&
			candidate[n - 1] !== candidate[n - 2]
		) {
			this.consecutiveBlocks += 1;
			return {
				kind: "oscillation",
				toolName: lastToolName,
				consecutiveBlocks: this.consecutiveBlocks,
			};
		}

		this.turnHistory.push(turnSig);
		if (this.turnHistory.length > 16) {
			this.turnHistory.shift();
		}
		this.consecutiveBlocks = 0;
		return undefined;
	}
}
