import { describe, expect, it } from "vitest";
import {
	isReasoningRunaway,
	REASONING_RUNAWAY_MS,
	REASONING_RUNAWAY_TOKEN_THRESHOLD,
	ReasoningRunawayWatch,
} from "./reasoning-runaway";

describe("isReasoningRunaway", () => {
	const base = { sawReasoning: true, sawOutput: false };
	it.each([
		["under both limits", { ...base, elapsedMs: 1_000 }, false],
		["at the time limit", { ...base, elapsedMs: REASONING_RUNAWAY_MS }, true],
		[
			"over the token limit",
			{
				...base,
				elapsedMs: 1_000,
				reasoningTokens: REASONING_RUNAWAY_TOKEN_THRESHOLD + 1,
			},
			true,
		],
		[
			"exactly at the token limit",
			{
				...base,
				elapsedMs: 1_000,
				reasoningTokens: REASONING_RUNAWAY_TOKEN_THRESHOLD,
			},
			false,
		],
		[
			"output already started",
			{ ...base, sawOutput: true, elapsedMs: REASONING_RUNAWAY_MS * 2 },
			false,
		],
		[
			"no reasoning seen",
			{
				sawReasoning: false,
				sawOutput: false,
				elapsedMs: REASONING_RUNAWAY_MS,
			},
			false,
		],
		[
			"tokens reported without deltas",
			{
				sawReasoning: false,
				sawOutput: false,
				elapsedMs: 1,
				reasoningTokens: 9_000,
			},
			true,
		],
	])("%s", (_label, input, expected) => {
		expect(isReasoningRunaway(input)).toBe(expected);
	});
});

describe("ReasoningRunawayWatch", () => {
	it("reports once, again only on a new token count, and clears once", () => {
		const watch = new ReasoningRunawayWatch(0);
		watch.noteReasoning();
		expect(watch.check(REASONING_RUNAWAY_MS - 1)).toBeUndefined();
		expect(watch.check(REASONING_RUNAWAY_MS)).toEqual({
			elapsedMs: REASONING_RUNAWAY_MS,
		});
		expect(watch.check(REASONING_RUNAWAY_MS + 5_000)).toBeUndefined();
		watch.noteReasoningTokens(8_000);
		expect(watch.check(REASONING_RUNAWAY_MS + 6_000)).toEqual({
			elapsedMs: REASONING_RUNAWAY_MS + 6_000,
			reasoningTokens: 8_000,
		});
		expect(watch.check(REASONING_RUNAWAY_MS + 7_000)).toBeUndefined();
		expect(watch.isFlagged).toBe(true);
		expect(watch.noteOutput()).toBe(true);
		expect(watch.noteOutput()).toBe(false);
		expect(watch.finish()).toBe(false);
		expect(watch.check(REASONING_RUNAWAY_MS * 3)).toBeUndefined();
	});

	it("never clears what it never showed", () => {
		const watch = new ReasoningRunawayWatch(0);
		watch.noteReasoning();
		expect(watch.noteOutput()).toBe(false);
		expect(watch.check(REASONING_RUNAWAY_MS * 2)).toBeUndefined();
		expect(watch.finish()).toBe(false);
	});

	it("ignores counts that are not real positive numbers", () => {
		const watch = new ReasoningRunawayWatch(0);
		watch.noteReasoning();
		watch.noteReasoningTokens(0);
		watch.noteReasoningTokens(Number.NaN);
		watch.noteReasoningTokens(undefined);
		expect(watch.check(REASONING_RUNAWAY_MS)).toEqual({
			elapsedMs: REASONING_RUNAWAY_MS,
		});
	});

	it("detects repeated reasoning chunks and triggers abort", () => {
		const watch = new ReasoningRunawayWatch(0);
		const block = "Let me re-verify the exact same condition in the file before editing anything else. ".repeat(2);
		for (let i = 0; i < 5; i++) {
			watch.noteReasoningDelta(block);
		}
		expect(watch.shouldAbort(1_000)?.reason).toBe("reasoning_repetition");
	});

	it("enforces hardAbort budget for local models when no output arrives", () => {
		const watch = new ReasoningRunawayWatch(0, {
			hardAbort: { maxTokens: 8_192, maxMs: 180_000 },
		});
		watch.noteReasoning();
		watch.noteReasoningTokens(8_192);
		expect(watch.shouldAbort(10_000)?.reason).toBe("reasoning_budget_exceeded");
	});
});
