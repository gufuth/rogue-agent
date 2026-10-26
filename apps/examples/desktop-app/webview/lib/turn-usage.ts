import type { ChatMessage } from "@/lib/chat-schema";
import { spendSourceLabel } from "@/lib/routing/spend-ledger";

/**
 * One turn's cost and tokens, read from the usage meta the chat already
 * carries on its messages (the same figures the session total and the spend
 * ledger are built from). No new network calls.
 *
 * Which rows carry usage: in stored history every model request is one row
 * with that request's figures; in a live turn before history reloads, the
 * turn's answer row carries the turn total. Either way, summing each row once
 * gives the turn total.
 */
export type TurnUsage = {
	/** Cost of the turn in USD (OpenRouter's figure where it gave one). */
	costUsd?: number;
	/** Part of costUsd priced from the model catalog. */
	estimatedUsd?: number;
	inputTokens?: number;
	/** Output tokens including reasoning tokens (both are billed as output). */
	outputTokens?: number;
	/** Input tokens served from the provider's prompt cache (part of input). */
	cacheReadTokens?: number;
};

const finite = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;

/** Sums usage meta over the given rows, counting each row id once. */
export function sumTurnUsage(
	messages: Iterable<ChatMessage>,
): TurnUsage | undefined {
	const seen = new Set<string>();
	let cost: number | undefined;
	let estimated: number | undefined;
	let input: number | undefined;
	let output: number | undefined;
	let cached: number | undefined;
	const add = (sum: number | undefined, value: unknown) => {
		const n = finite(value);
		return n === undefined ? sum : (sum ?? 0) + n;
	};
	for (const message of messages) {
		if (seen.has(message.id)) continue;
		seen.add(message.id);
		const meta = message.meta;
		if (!meta) continue;
		cost = add(cost, meta.totalCost);
		estimated = add(estimated, meta.estimatedCost);
		input = add(input, meta.inputTokens);
		if (
			finite(meta.outputTokens) !== undefined ||
			finite(meta.reasoningTokens) !== undefined
		) {
			output = add(add(output, meta.outputTokens) ?? 0, meta.reasoningTokens);
		}
		cached = add(cached, meta.cacheReadTokens);
	}
	if (
		cost === undefined &&
		input === undefined &&
		output === undefined &&
		cached === undefined
	) {
		return undefined;
	}
	return {
		...(cost !== undefined ? { costUsd: cost } : {}),
		...(estimated !== undefined ? { estimatedUsd: estimated } : {}),
		...(input !== undefined ? { inputTokens: input } : {}),
		...(output !== undefined ? { outputTokens: output } : {}),
		...(cached !== undefined ? { cacheReadTokens: cached } : {}),
	};
}

/** Same rounding as the session list's cost column. */
function formatCost(value: number): string {
	if (value < 0.01) return `$${value.toFixed(4)}`;
	if (value < 1) return `$${value.toFixed(3)}`;
	return `$${value.toFixed(2)}`;
}

/** Same compact form as the session list's token column. */
function formatTokens(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
	if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
	return `${Math.round(value)}`;
}

/**
 * "$0.012 · 4.1k in / 380 out · 62% cached". Each part is left out when its
 * numbers are unknown or zero, and the whole line is null when nothing is
 * left. "est." follows the cost when any of it was priced from the catalog,
 * the same cases the spend bar labels "estimated" or "partly estimated".
 */
export function formatTurnUsage(usage: TurnUsage | undefined): string | null {
	if (!usage) return null;
	const parts: string[] = [];
	const cost = finite(usage.costUsd);
	if (cost !== undefined && cost > 0) {
		const source = spendSourceLabel({
			todayUsd: cost,
			todayEstimatedUsd: finite(usage.estimatedUsd) ?? 0,
		});
		parts.push(
			source === "from OpenRouter"
				? formatCost(cost)
				: `${formatCost(cost)} est.`,
		);
	}
	const input = finite(usage.inputTokens) ?? 0;
	const output = finite(usage.outputTokens) ?? 0;
	if (input + output > 0) {
		parts.push(`${formatTokens(input)} in / ${formatTokens(output)} out`);
	}
	const cached = finite(usage.cacheReadTokens) ?? 0;
	if (input > 0 && cached > 0) {
		const share = Math.min(100, Math.round((cached / input) * 100));
		if (share > 0) parts.push(`${share}% cached`);
	}
	return parts.length > 0 ? parts.join(" · ") : null;
}

/** Tooltip for the line: where the cost came from, in the spend bar's words. */
export function turnUsageTitle(
	usage: TurnUsage | undefined,
): string | undefined {
	const cost = finite(usage?.costUsd);
	if (cost === undefined || cost <= 0) return undefined;
	const source = spendSourceLabel({
		todayUsd: cost,
		todayEstimatedUsd: finite(usage?.estimatedUsd) ?? 0,
	});
	return `Cost of this turn, ${source}.`;
}
