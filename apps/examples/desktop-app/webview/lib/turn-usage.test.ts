import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { formatTurnUsage, sumTurnUsage, turnUsageTitle } from "./turn-usage";

function row(id: string, meta?: ChatMessage["meta"]): ChatMessage {
	return {
		id,
		sessionId: "s",
		role: "assistant",
		content: "",
		createdAt: 1,
		...(meta ? { meta } : {}),
	} as ChatMessage;
}

describe("formatTurnUsage", () => {
	it("shows cost, tokens and the cached share", () => {
		expect(
			formatTurnUsage({
				costUsd: 0.012,
				inputTokens: 4100,
				outputTokens: 380,
				cacheReadTokens: 2542,
			}),
		).toBe("$0.012 · 4.1k in / 380 out · 62% cached");
	});

	it("marks the cost est. when any of it was priced from the catalog", () => {
		expect(formatTurnUsage({ costUsd: 0.02, estimatedUsd: 0.005 })).toBe(
			"$0.020 est.",
		);
		expect(formatTurnUsage({ costUsd: 0.02, estimatedUsd: 0.02 })).toBe(
			"$0.020 est.",
		);
		expect(formatTurnUsage({ costUsd: 0.02, estimatedUsd: 0 })).toBe("$0.020");
	});

	it("uses the session list's rounding for small and large amounts", () => {
		expect(formatTurnUsage({ costUsd: 0.0021 })).toBe("$0.0021");
		expect(formatTurnUsage({ costUsd: 1.234 })).toBe("$1.23");
		expect(formatTurnUsage({ inputTokens: 2_500_000, outputTokens: 12 })).toBe(
			"2.5m in / 12 out",
		);
	});

	it("hides the line when nothing is known", () => {
		expect(formatTurnUsage(undefined)).toBeNull();
		expect(formatTurnUsage({})).toBeNull();
		expect(
			formatTurnUsage({ costUsd: 0, inputTokens: 0, outputTokens: 0 }),
		).toBeNull();
		expect(
			formatTurnUsage({ costUsd: Number.NaN, inputTokens: -1 }),
		).toBeNull();
	});

	it("hides each unknown part on its own", () => {
		// No cost: tokens only. No cache figure: no cached part.
		expect(formatTurnUsage({ inputTokens: 900, outputTokens: 40 })).toBe(
			"900 in / 40 out",
		);
		// Cost only.
		expect(formatTurnUsage({ costUsd: 0.5 })).toBe("$0.500");
		// Cached tokens without an input count cannot be a share.
		expect(formatTurnUsage({ costUsd: 0.5, cacheReadTokens: 100 })).toBe(
			"$0.500",
		);
	});

	it("caps the cached share at 100%", () => {
		expect(
			formatTurnUsage({
				inputTokens: 100,
				outputTokens: 1,
				cacheReadTokens: 150,
			}),
		).toBe("100 in / 1 out · 100% cached");
	});

	it("titles the line with the spend bar's source words", () => {
		expect(turnUsageTitle({ costUsd: 0.02 })).toBe(
			"Cost of this turn, from OpenRouter.",
		);
		expect(turnUsageTitle({ costUsd: 0.02, estimatedUsd: 0.01 })).toBe(
			"Cost of this turn, partly estimated.",
		);
		expect(turnUsageTitle({ inputTokens: 5 })).toBeUndefined();
	});
});

describe("sumTurnUsage", () => {
	it("returns undefined when no row carries usage", () => {
		expect(sumTurnUsage([row("a"), row("b", { toolName: "x" })])).toBe(
			undefined,
		);
	});

	it("sums per-request rows (stored history shape)", () => {
		expect(
			sumTurnUsage([
				row("r1", {
					inputTokens: 1000,
					outputTokens: 50,
					cacheReadTokens: 600,
					totalCost: 0.004,
				}),
				row("r2", {
					inputTokens: 1200,
					outputTokens: 80,
					reasoningTokens: 20,
					cacheReadTokens: 900,
					totalCost: 0.006,
					estimatedCost: 0.006,
				}),
			]),
		).toEqual({
			costUsd: 0.01,
			estimatedUsd: 0.006,
			inputTokens: 2200,
			outputTokens: 150,
			cacheReadTokens: 1500,
		});
	});

	it("reads a live turn whose answer row carries the turn total", () => {
		expect(
			sumTurnUsage([
				row("narration"),
				row("answer", {
					inputTokens: 4100,
					outputTokens: 380,
					totalCost: 0.012,
				}),
			]),
		).toEqual({ costUsd: 0.012, inputTokens: 4100, outputTokens: 380 });
	});

	it("counts a row once even when it appears twice", () => {
		const answer = row("answer", { totalCost: 0.01, inputTokens: 10 });
		expect(sumTurnUsage([answer, answer])).toEqual({
			costUsd: 0.01,
			inputTokens: 10,
		});
	});
});
