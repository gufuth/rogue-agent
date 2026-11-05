import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { summarizeLatestTurn } from "@/components/rogue-mascot/latest-turn";
import { MASCOT_SVG } from "@/components/rogue-mascot/mascot-svgs.generated";
import type { ChatMessage, ChatSessionStatus } from "@/lib/chat-schema";
import { RETRY_CONTINUATION_PROMPT } from "@/lib/routing/handoff";
import {
	countPendingMistakeLimitQuestions,
	deriveMascotState,
	isFailureBannerKind,
	type MascotRunInput,
	mascotAssetName,
	mascotAssetPath,
	ROGUE_MASCOT_STATES,
} from "./rogue-mascot-state";

function input(overrides: Partial<MascotRunInput>): MascotRunInput {
	return { status: "idle", pendingToolApprovalCount: 0, ...overrides };
}

const ALL_STATUSES: ChatSessionStatus[] = [
	"idle",
	"starting",
	"running",
	"stopping",
	"completed",
	"cancelled",
	"failed",
	"error",
];

describe("loop-guard question (f33)", () => {
	it("reads as approval, not working, while the question waits on the owner", () => {
		for (const status of ["running", "stopping", "starting"] as const) {
			expect(
				deriveMascotState(input({ status, pendingMistakeLimitCount: 1 })),
			).toBe("approval");
		}
		expect(deriveMascotState(input({ status: "running" }))).toBe("working");
	});

	it("only the loop-guard question counts; other ask-questions stay working", () => {
		const loopGuard = { context: { agentId: "desktop-mistake-limit" } };
		const other = { context: { agentId: "agent-1" } };
		expect(countPendingMistakeLimitQuestions([other, {}])).toBe(0);
		expect(countPendingMistakeLimitQuestions([other, loopGuard])).toBe(1);
		expect(
			deriveMascotState(
				input({
					status: "running",
					pendingMistakeLimitCount: countPendingMistakeLimitQuestions([other]),
				}),
			),
		).toBe("working");
	});
});

describe("deriveMascotState", () => {
	it("maps every real session status to the expected mascot", () => {
		const expected: Record<ChatSessionStatus, string> = {
			idle: "idle",
			starting: "working",
			running: "working",
			stopping: "working",
			// Completed without a confirmed result stays neutral.
			completed: "idle",
			cancelled: "idle",
			failed: "error",
			error: "error",
		};
		for (const status of ALL_STATUSES) {
			expect(deriveMascotState(input({ status })), status).toBe(
				expected[status],
			);
		}
	});

	it("shows listening only right after the owner's own prompt", () => {
		expect(
			deriveMascotState(
				input({ status: "starting", lastMessageIsUserPrompt: true }),
			),
		).toBe("listening");
		expect(
			deriveMascotState(
				input({ status: "starting", lastMessageIsUserPrompt: false }),
			),
		).toBe("working");
	});

	it("treats cloud provisioning as working, not listening", () => {
		expect(
			deriveMascotState(
				input({
					status: "starting",
					lastMessageIsUserPrompt: true,
					isProvisioning: true,
				}),
			),
		).toBe("working");
	});

	it("shows idle while a history session is hydrating", () => {
		expect(
			deriveMascotState(
				input({
					status: "starting",
					isSessionSwitching: true,
					lastMessageIsUserPrompt: true,
					pendingToolApprovalCount: 2,
				}),
			),
		).toBe("idle");
	});

	it("shows done only for a real completed result", () => {
		expect(
			deriveMascotState(
				input({
					status: "completed",
					lastFinishReason: "completed",
					latestTurnHasAssistantResult: true,
				}),
			),
		).toBe("done");
		// No assistant result: not done.
		expect(
			deriveMascotState(
				input({ status: "completed", lastFinishReason: "completed" }),
			),
		).toBe("idle");
		// Unknown finish reason: not done.
		expect(
			deriveMascotState(
				input({ status: "completed", latestTurnHasAssistantResult: true }),
			),
		).toBe("idle");
	});

	it.each([
		"max_iterations",
		"mistake_limit",
		"aborted",
		"error",
	])("never shows done when the run ended with %s", (finishReason) => {
		expect(
			deriveMascotState(
				input({
					status: "completed",
					lastFinishReason: finishReason,
					latestTurnHasAssistantResult: true,
				}),
			),
		).not.toBe("done");
	});

	it("never maps cancelled to done", () => {
		expect(
			deriveMascotState(
				input({
					status: "cancelled",
					lastFinishReason: "completed",
					latestTurnHasAssistantResult: true,
				}),
			),
		).toBe("idle");
	});

	it("shows error for a partial failure even when some text came back", () => {
		expect(
			deriveMascotState(
				input({
					status: "completed",
					lastFinishReason: "completed",
					latestTurnHasAssistantResult: true,
					latestTurnHasUnrecoveredError: true,
				}),
			),
		).toBe("error");
		expect(
			deriveMascotState(
				input({
					status: "completed",
					lastFinishReason: "completed",
					latestTurnHasAssistantResult: true,
					error: "Write failed for one file",
				}),
			),
		).toBe("error");
	});

	it.each([
		"failure",
		"stall",
		"spend",
	])("shows error under a %s routing banner", (kind) => {
		expect(isFailureBannerKind(kind)).toBe(true);
		expect(
			deriveMascotState(
				input({
					status: "completed",
					lastFinishReason: "completed",
					latestTurnHasAssistantResult: true,
					routingBannerKind: kind,
				}),
			),
		).toBe("error");
	});

	it.each([
		"declined",
		"info",
	])("does not treat a %s banner as a failure", (kind) => {
		expect(isFailureBannerKind(kind)).toBe(false);
		expect(
			deriveMascotState(input({ status: "idle", routingBannerKind: kind })),
		).toBe("idle");
	});

	it("ignores a blank session error string", () => {
		expect(deriveMascotState(input({ status: "idle", error: "  " }))).toBe(
			"idle",
		);
	});

	it("keeps approval up whatever the run status says, until the owner decides", () => {
		for (const status of ALL_STATUSES) {
			expect(
				deriveMascotState(
					input({
						status,
						pendingToolApprovalCount: 1,
						routingBannerKind: "failure",
						lastFinishReason: "completed",
						latestTurnHasAssistantResult: true,
					}),
				),
				status,
			).toBe("approval");
		}
		// Owner decided: the count drops to zero and the run goes back to working.
		expect(
			deriveMascotState(
				input({ status: "running", pendingToolApprovalCount: 0 }),
			),
		).toBe("working");
	});
});

describe("mascot assets", () => {
	it("uses the one canonical black art for every state", () => {
		for (const state of ROGUE_MASCOT_STATES) {
			expect(mascotAssetName(state)).toBe(`${state}.svg`);
		}
		expect(mascotAssetPath("error")).toBe("/rogue-agent/assets/svg/error.svg");
	});

	it("ships no inverse art", () => {
		const dir = join(__dirname, "..", "public", "rogue-agent", "assets", "svg");
		expect(readdirSync(dir).filter((name) => name.includes("inverse"))).toEqual(
			[],
		);
		expect(Object.keys(MASCOT_SVG).sort()).toEqual(
			[...ROGUE_MASCOT_STATES].sort(),
		);
	});

	it("embeds the approved SVGs byte for byte", () => {
		const dir = join(__dirname, "..", "public", "rogue-agent", "assets", "svg");
		for (const state of ROGUE_MASCOT_STATES) {
			expect(MASCOT_SVG[state]).toBe(
				readFileSync(join(dir, `${state}.svg`), "utf8"),
			);
		}
	});
});

let nextId = 0;
function msg(
	role: ChatMessage["role"],
	content: string,
	meta?: ChatMessage["meta"],
): ChatMessage {
	nextId += 1;
	return {
		id: `m${nextId}`,
		sessionId: "s1",
		role,
		content,
		createdAt: nextId,
		...(meta ? { meta } : {}),
	};
}

describe("summarizeLatestTurn", () => {
	it("flags a just-submitted prompt", () => {
		const turn = summarizeLatestTurn([
			msg("assistant", "old"),
			msg("user", "fix it"),
		]);
		expect(turn).toEqual({
			lastMessageIsUserPrompt: true,
			hasAssistantResult: false,
			hasUnrecoveredError: false,
			isAwaitingRetryResend: false,
		});
	});

	it("flags the app's own retry resend until something answers it", () => {
		const waiting = summarizeLatestTurn([
			msg("user", "fix it"),
			msg("error", "Provider timed out"),
			msg("user", RETRY_CONTINUATION_PROMPT),
		]);
		expect(waiting.isAwaitingRetryResend).toBe(true);
		expect(waiting.lastMessageIsUserPrompt).toBe(false);

		const answered = summarizeLatestTurn([
			msg("user", "fix it"),
			msg("error", "Provider timed out"),
			msg("user", RETRY_CONTINUATION_PROMPT),
			msg("assistant", "Done after retry."),
		]);
		expect(answered.isAwaitingRetryResend).toBe(false);
	});

	it("counts an error after the last answer as unrecovered", () => {
		const turn = summarizeLatestTurn([
			msg("user", "fix it"),
			msg("assistant", "Edited two files."),
			msg("error", "Write failed"),
		]);
		expect(turn.hasAssistantResult).toBe(true);
		expect(turn.hasUnrecoveredError).toBe(true);
	});

	it("treats an error followed by an answer as recovered", () => {
		const turn = summarizeLatestTurn([
			msg("user", "fix it"),
			msg("error", "Provider timed out"),
			msg("assistant", "Done after retry."),
		]);
		expect(turn.hasUnrecoveredError).toBe(false);
		expect(turn.hasAssistantResult).toBe(true);
	});

	it("does not stop at steering notes, and ignores errors from earlier turns", () => {
		const turn = summarizeLatestTurn([
			msg("user", "first"),
			msg("error", "old failure"),
			msg("user", "second"),
			msg("user", "[SYSTEM] call the completion tool", { userRunSpan: 0 }),
			msg("assistant", "Here it is."),
		]);
		expect(turn.lastMessageIsUserPrompt).toBe(false);
		expect(turn.hasUnrecoveredError).toBe(false);
		expect(turn.hasAssistantResult).toBe(true);
	});
});
