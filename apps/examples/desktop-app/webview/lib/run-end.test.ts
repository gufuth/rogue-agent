import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { endCardText, firstSentence, formatEndCost, resultTarget, savedAgo, summarizeRunEnd } from "./run-end";

const msg = (o: Partial<ChatMessage> & { id: string; role: ChatMessage["role"] }): ChatMessage =>
	({ sessionId: "s", content: "", createdAt: 0, ...o }) as ChatMessage;

const edit = (id: string, createdAt: number, path: string): ChatMessage =>
	msg({
		id,
		role: "tool",
		createdAt,
		content: JSON.stringify({
			toolName: "editor",
			input: { path, old_text: "a", new_text: "b\nc" },
			result: {},
		}),
	});

const plan = (id: string, createdAt: number): ChatMessage =>
	msg({
		id,
		role: "tool",
		createdAt,
		content: JSON.stringify({ toolName: "set_plan", input: { stages: [] }, result: "ok" }),
	});

const run = (): ChatMessage[] => [
	msg({ id: "u", role: "user", content: "do it", createdAt: 1_000 }),
	plan("p", 2_000),
	edit("e1", 3_000, "a.ts"),
	edit("e2", 4_000, "b.ts"),
	msg({ id: "a", role: "assistant", content: "Done.", createdAt: 131_000 }),
];

describe("summarizeRunEnd", () => {
	it("counts files and the clock from the saved messages", () => {
		const summary = summarizeRunEnd(run(), "completed");
		expect(summary?.filesChanged).toBe(2);
		expect(summary?.durationMs).toBe(130_000);
		expect(summary?.runId).toBe("u");
	});

	it("is silent while the run is going, or with no tool work", () => {
		expect(summarizeRunEnd(run(), "running")).toBeNull();
		const chatOnly = [
			msg({ id: "u", role: "user", content: "hi", createdAt: 1 }),
			msg({ id: "a", role: "assistant", content: "hello", createdAt: 2 }),
		];
		expect(summarizeRunEnd(chatOnly, "completed")).toBeNull();
	});

	it("does not count the plan tools as work", () => {
		const onlyPlan = [
			msg({ id: "u", role: "user", content: "hi", createdAt: 1 }),
			plan("p", 2),
			msg({ id: "a", role: "assistant", content: "hello", createdAt: 3 }),
		];
		expect(summarizeRunEnd(onlyPlan, "completed")).toBeNull();
	});
});

describe("endCardText", () => {
	it("reads Done, clock and files, never money", () => {
		expect(endCardText({ durationMs: 130_000, costUsd: 0.04, filesChanged: 3, additions: 0, deletions: 0, sentence: null, paths: [], runId: "u" })).toBe(
			"Done · 2:10 · 3 files changed",
		);
		expect(endCardText({ durationMs: null, costUsd: null, filesChanged: 1, additions: 0, deletions: 0, sentence: null, paths: [], runId: "u" })).toBe(
			"Done · 1 file changed",
		);
	});

	it("shows three decimals under a cent", () => {
		expect(formatEndCost(0.004)).toBe("$0.004");
		expect(formatEndCost(0.04)).toBe("$0.04");
	});
});

describe("run end extras", () => {
	it("takes the first sentence of the answer, without markup", () => {
		expect(firstSentence("**Done.** I made the page. It has a form.")).toBe("I made the page.");
		expect(firstSentence("I made the to-do page and started it. More.")).toBe(
			"I made the to-do page and started it.",
		);
		expect(firstSentence("   ")).toBeNull();
	});
	it("opens the page if there is one, else the folder", () => {
		expect(resultTarget(["C:/proj/a.js", "C:/proj/index.html"])).toBe("C:/proj/index.html");
		expect(resultTarget(["C:/proj/src/a.js"])).toBe("C:/proj/src");
		expect(resultTarget(["a.js"], "C:/proj")).toBe("C:/proj/a.js".replace("/a.js", ""));
		expect(resultTarget(["a.js"])).toBeNull();
	});
});

describe("savedAgo", () => {
	it("reads in plain minutes and hours", () => {
		const t = 1_000_000_000_000;
		expect(savedAgo(t, t + 10_000)).toBe("Saved just now");
		expect(savedAgo(t, t + 120_000)).toBe("Saved 2 min ago");
		expect(savedAgo(t, t + 3 * 3_600_000)).toBe("Saved 3 h ago");
		expect(savedAgo(undefined, t)).toBeNull();
	});
});

