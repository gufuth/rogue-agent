import { describe, expect, it } from "vitest";
import {
	describeReasoningRunaway,
	isPlainTextToolCallNotice,
	readReasoningRunaway,
	reasoningRunawaySeconds,
} from "./model-guard-notices";

describe("isPlainTextToolCallNotice", () => {
	it.each([
		[{ kind: "plain_text_tool_call", toolName: "read_files" }, true],
		[{ kind: "provider_retry_wait" }, false],
		[undefined, false],
		["plain_text_tool_call", false],
	])("%j -> %s", (metadata, expected) => {
		expect(isPlainTextToolCallNotice(metadata)).toBe(expected);
	});
});

describe("readReasoningRunaway", () => {
	it("reads a started notice with a token count", () => {
		expect(
			readReasoningRunaway({
				kind: "reasoning_runaway",
				phase: "started",
				elapsedMs: 90_000,
				reasoningTokens: 7_000,
			}),
		).toEqual({ phase: "started", elapsedMs: 90_000, reasoningTokens: 7_000 });
	});

	it("drops a token count that is not a real positive integer", () => {
		expect(
			readReasoningRunaway({
				kind: "reasoning_runaway",
				phase: "started",
				elapsedMs: 90_000,
				reasoningTokens: -3,
			}),
		).toEqual({ phase: "started", elapsedMs: 90_000 });
	});

	it("reads finished", () => {
		expect(
			readReasoningRunaway({ kind: "reasoning_runaway", phase: "finished" }),
		).toEqual({ phase: "finished" });
	});

	it("ignores other notices", () => {
		expect(readReasoningRunaway({ kind: "provider_retry_wait" })).toBeNull();
		expect(readReasoningRunaway(null)).toBeNull();
		expect(
			readReasoningRunaway({ kind: "reasoning_runaway", phase: "odd" }),
		).toBeNull();
	});
});

describe("describeReasoningRunaway", () => {
	it("shows seconds only when no token count was reported", () => {
		expect(
			describeReasoningRunaway({ phase: "started", elapsedMs: 90_000 }),
		).toBe("Still thinking: 90 seconds, no output yet. Stop it any time.");
	});

	it("counts up from when the notice arrived", () => {
		const notice = { phase: "started" as const, elapsedMs: 90_400 };
		expect(reasoningRunawaySeconds(notice, 12_000)).toBe(102);
		expect(describeReasoningRunaway(notice, 12_000)).toBe(
			"Still thinking: 102 seconds, no output yet. Stop it any time.",
		);
	});

	it("includes the provider's reasoning-token count", () => {
		expect(
			describeReasoningRunaway({
				phase: "started",
				elapsedMs: 30_000,
				reasoningTokens: 7_250,
			}),
		).toBe(
			"Still thinking: 30 seconds, 7,250 reasoning tokens, no output yet. Stop it any time.",
		);
	});
});
