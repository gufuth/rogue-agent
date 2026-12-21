import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import {
	advanceWorkClock,
	COMMAND_QUIET_AFTER_MS,
	NEW_WORK_CLOCK,
	workedMs,
	derivePinnedStripState,
	deriveRunProgress,
	describeToolCall,
	STREAM_FRESH_MS,
	formatElapsed,
	QUIET_AFTER_MS,
	STUCK_AFTER_MS,
} from "./run-progress";
import { INITIAL_LIVE_TURN_TELEMETRY } from "@/hooks/use-chat-session";

let n = 0;
const msg = (role: string, content: string, extra: object = {}): ChatMessage =>
	({
		id: `m${n++}`,
		role,
		content,
		createdAt: 1_000 + n,
		...extra,
	}) as ChatMessage;

const user = () => msg("user", "fix it");
const doneTool = (name: string) =>
	msg("tool", JSON.stringify({ toolName: name, input: {}, result: { ok: 1 } }));
const openTool = (name: string) =>
	msg("tool", JSON.stringify({ toolName: name, input: {} }));

const base = {
	status: "running",
	now: 100_000,
	lastActivityAt: 100_000,
	pendingApprovals: 0,
	pendingQuestions: 0,
	streaming: false,
};

describe("deriveRunProgress", () => {
	it("is null when the run is not busy", () => {
		expect(
			deriveRunProgress({ ...base, status: "idle", messages: [user()] }),
		).toBeNull();
	});

	it("names the running tool and counts finished steps", () => {
		const p = deriveRunProgress({
			...base,
			messages: [user(), doneTool("read_files"), doneTool("editor"), openTool("editor")],
		});
		expect(p?.nowLabel).toBe("Editing files");
		expect(p?.stepsDone).toBe(2);
		expect(p?.light).toBe("working");
	});

	it("goes quiet then stuck by silence", () => {
		const messages = [user()];
		const at = (ms: number) =>
			deriveRunProgress({ ...base, messages, now: 100_000 + ms })?.light;
		expect(at(QUIET_AFTER_MS - 1)).toBe("working");
		expect(at(QUIET_AFTER_MS)).toBe("quiet");
		expect(at(STUCK_AFTER_MS)).toBe("stuck");
	});

	it("gives a running command more room before it counts as quiet", () => {
		const p = deriveRunProgress({
			...base,
			messages: [user(), openTool("run_commands")],
			now: 100_000 + STUCK_AFTER_MS,
		});
		expect(p?.waitingOnCommand).toBe(true);
		expect(p?.nowLabel).toBe("Waiting on a command");
		expect(p?.light).toBe("working");
		const later = deriveRunProgress({
			...base,
			messages: [user(), openTool("run_commands")],
			now: 100_000 + COMMAND_QUIET_AFTER_MS,
		});
		expect(later?.light).toBe("quiet");
	});

	it("says needs-you when an approval or question is pending", () => {
		const p = deriveRunProgress({
			...base,
			messages: [user(), openTool("editor")],
			pendingApprovals: 1,
			now: 100_000 + STUCK_AFTER_MS * 2,
		});
		expect(p?.light).toBe("needs-you");
		expect(p?.nowLabel).toBe("Waiting for your answer");
	});

	it("never calls a stopping run stuck", () => {
		const p = deriveRunProgress({
			...base,
			status: "stopping",
			messages: [user()],
			now: 100_000 + STUCK_AFTER_MS * 3,
		});
		expect(p?.light).toBe("working");
		expect(p?.nowLabel).toBe("Stopping");
	});
});

describe("deriveRunProgress label follows the latest real event", () => {
	const assistant = (content: string) => msg("assistant", content);

	it("names the file a read is touching", () => {
		const p = deriveRunProgress({
			...base,
			messages: [
				user(),
				msg(
					"tool",
					JSON.stringify({ toolName: "read_files", input: { files: [{ path: "src/app/main.ts" }] } }),
				),
			],
		});
		expect(p?.nowLabel).toBe("Reading main.ts");
	});

	it("names the command a run is waiting on", () => {
		const p = deriveRunProgress({
			...base,
			messages: [
				user(),
				msg("tool", JSON.stringify({ toolName: "run_commands", input: { commands: ["npm test"] } })),
			],
		});
		expect(p?.nowLabel).toBe("Running the tests (still going)");
		expect(p?.waitingOnCommand).toBe(true);
	});

	it("says what it searches for", () => {
		expect(describeToolCall("search_web", { query: "vitest jsdom" })).toBe('Searching for "vitest jsdom"');
		expect(describeToolCall("search_web", {})).toBe("Searching the web");
	});

	it("says Writing the answer only while words are still arriving", () => {
		const messages = [user(), assistant("Here is what I found")];
		const at = (ms: number, streaming = true) =>
			deriveRunProgress({ ...base, messages, streaming, now: 100_000 + ms })?.nowLabel;
		expect(at(0)).toBe("Writing the answer");
		expect(at(STREAM_FRESH_MS - 1)).toBe("Writing the answer");
		// The stream handle is still open, but no text has arrived for a while.
		expect(at(STREAM_FRESH_MS)).toBe("Thinking");
		expect(at(0, false)).toBe("Thinking");
	});

	it("does not say Writing the answer right after a tool finished", () => {
		const p = deriveRunProgress({
			...base,
			streaming: true,
			messages: [user(), assistant("Let me look"), doneTool("read_files")],
		});
		expect(p?.nowLabel).toBe("Thinking");
	});

	it("does not say Writing the answer when the assistant message has no text yet", () => {
		const p = deriveRunProgress({ ...base, streaming: true, messages: [user(), assistant("")] });
		expect(p?.nowLabel).toBe("Thinking");
	});

	it("keeps the plain label when the input names nothing", () => {
		expect(describeToolCall("editor", {})).toBe("Editing files");
		expect(describeToolCall("something_new", {})).toBe("Working on it");
		expect(describeToolCall("set_plan", {})).toBe("Planning the work");
	});
});

describe("formatElapsed", () => {
	it("formats minutes and hours", () => {
		expect(formatElapsed(0)).toBe("0:00");
		expect(formatElapsed(65_000)).toBe("1:05");
		expect(formatElapsed(3_725_000)).toBe("1:02:05");
		expect(formatElapsed(Number.NaN)).toBe("0:00");
	});
});

describe("work clock", () => {
	it("counts time from the start", () => {
		expect(workedMs(1_000, 81_000, NEW_WORK_CLOCK)).toBe(80_000);
		expect(formatElapsed(workedMs(1_000, 81_000, NEW_WORK_CLOCK))).toBe("1:20");
	});

	it("pauses while the owner is being asked and carries on after", () => {
		let clock = advanceWorkClock(NEW_WORK_CLOCK, 10_000, false);
		clock = advanceWorkClock(clock, 20_000, true);
		// Ten more seconds pass while waiting: the clock does not move.
		expect(workedMs(0, 20_000, clock)).toBe(20_000);
		expect(workedMs(0, 30_000, clock)).toBe(20_000);
		clock = advanceWorkClock(clock, 30_000, false);
		expect(workedMs(0, 35_000, clock)).toBe(25_000);
	});

	it("ignores repeated ticks in the same state", () => {
		const waiting = advanceWorkClock(NEW_WORK_CLOCK, 5_000, true);
		expect(advanceWorkClock(waiting, 9_000, true)).toBe(waiting);
		expect(advanceWorkClock(NEW_WORK_CLOCK, 9_000, false)).toBe(NEW_WORK_CLOCK);
	});
});

describe("derivePinnedStripState", () => {
	const now = 200_000;
	const baseStrip = {
		status: "running",
		providerId: "lmstudio",
		modelId: "ternary-bonsai-2.5-27b",
		messages: [msg("user", "Fix bug", 100_000)],
		pendingApprovals: 0,
		pendingQuestions: 0,
		contextUsed: 10_000,
		contextWindow: 32_768,
		now,
	};

	it("keeps OpenRouter heartbeats in deep_work instead of false stalling", () => {
		const s = derivePinnedStripState({
			...baseStrip,
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash",
			telemetry: {
				...INITIAL_LIVE_TURN_TELEMETRY,
				phase: "prefilling",
				turnStartedAt: now - 25_000,
				lastEventAt: now - 1_000,
				lastHeartbeatSource: "openrouter",
				lastHeartbeatAt: now - 1_000,
			},
		});
		expect(s.tier).toBe("deep_work");
		expect(s.phaseLabel).toContain("Waiting on cloud model (connected)");
	});

	it("detects Windows GPU spillover only when dedicated VRAM >=90% and shared delta >=512 MB", () => {
		const s = derivePinnedStripState({
			...baseStrip,
			telemetry: {
				...INITIAL_LIVE_TURN_TELEMETRY,
				phase: "streaming",
				turnStartedAt: now - 10_000,
				lastEventAt: now - 200,
				outputChars: 200,
				rollingTps: 9,
			},
			gpuBaselineSharedMb: 400,
			gpuSnapshot: {
				available: true,
				dedicated_used_mb: 11_400,
				dedicated_budget_mb: 12_000,
				shared_used_mb: 1_200,
				shared_budget_mb: 32_000,
			},
		});
		expect(s.tier).toBe("slow_degraded");
		expect(s.hairlineMode).toBe("paused_amber");
		expect(s.escalationReason).toContain("spilling into system RAM");
	});

	it("escalates to stalled Red after 30s silence in active LLM phase", () => {
		const s = derivePinnedStripState({
			...baseStrip,
			telemetry: {
				...INITIAL_LIVE_TURN_TELEMETRY,
				phase: "thinking",
				turnStartedAt: now - 35_000,
				lastEventAt: now - 31_000,
				reasoningChars: 120,
				reasoningTokens: 30,
			},
		});
		expect(s.tier).toBe("stalled");
		expect(s.hairlineMode).toBe("frozen_red");
	});

	it("computes Zed context ring against usable local budget (window - 4096)", () => {
		const s = derivePinnedStripState({
			...baseStrip,
			contextUsed: 25_000,
			contextWindow: 32_768,
			telemetry: {
				...INITIAL_LIVE_TURN_TELEMETRY,
				phase: "streaming",
				turnStartedAt: now - 2_000,
				lastEventAt: now - 100,
			},
		});
		expect(s.contextRing?.usableBudget).toBe(28_672);
		expect(s.contextRing?.tone).toBe("red");
	});
});
