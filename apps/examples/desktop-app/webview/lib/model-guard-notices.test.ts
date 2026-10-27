import { describe, expect, it } from "vitest";
import {
	describeReasoningRunaway,
	isPlainTextToolCallNotice,
	keepLiveGuardNotices,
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

describe("keepLiveGuardNotices", () => {
	const row = (id: string, createdAt: number, messageKind?: string) => ({
		id,
		createdAt,
		...(messageKind ? { meta: { messageKind } } : {}),
	});

	it("puts a live plain-text status line back into the saved transcript", () => {
		const history = [row("u", 1), row("a1", 10), row("sys", 30), row("a2", 40)];
		const live = [row("u", 1), row("guard", 20, "plain_text_tool_call")];
		expect(keepLiveGuardNotices(live, history).map((m) => m.id)).toEqual([
			"u",
			"a1",
			"guard",
			"sys",
			"a2",
		]);
	});

	it("drops other live-only rows as before", () => {
		const history = [row("u", 1), row("a", 10)];
		const live = [row("draft", 5)];
		expect(keepLiveGuardNotices(live, history).map((m) => m.id)).toEqual([
			"u",
			"a",
		]);
	});

	it("keeps only the saved line when the transcript already has one (Build 24)", () => {
		const saved = row("nudge_guard", 25, "plain_text_tool_call");
		const live = row("model-guard-1", 20, "plain_text_tool_call");
		expect(
			keepLiveGuardNotices([live], [row("u", 1), saved, row("nudge", 26)]).map(
				(m) => m.id,
			),
		).toEqual(["u", "nudge_guard", "nudge"]);
	});

	it("does not add the line twice", () => {
		const guard = row("guard", 20, "plain_text_tool_call");
		expect(
			keepLiveGuardNotices([guard], [row("u", 1), guard]).map((m) => m.id),
		).toEqual(["u", "guard"]);
	});
});