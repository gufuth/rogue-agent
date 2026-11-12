import { describe, expect, it } from "vitest";
import { formatTodaySpend, summarizeProject } from "@/lib/project-summary";

const NOW = new Date("2026-11-05T15:00:00").getTime();
const today = new Date("2026-11-05T09:00:00").toISOString();
const yesterday = new Date("2026-11-04T09:00:00").toISOString();

describe("summarizeProject", () => {
	it("counts a recent failure, not a finished run nobody opened", () => {
		const out = summarizeProject(
			[
				{ id: "a", status: "completed", startedAt: today },
				{ id: "b", status: "failed", startedAt: today },
				{ id: "c", status: "completed", startedAt: today },
			],
			new Set(["a"]),
			NOW,
		);
		expect(out.needsYou).toBe(1);
	});

	it("does not count a running session even when it is unread", () => {
		const out = summarizeProject(
			[{ id: "a", status: "running", startedAt: today }],
			new Set(["a"]),
			NOW,
		);
		expect(out.needsYou).toBe(0);
	});

	it("adds up only today's spend", () => {
		const out = summarizeProject(
			[
				{ id: "a", status: "completed", startedAt: today, totalCostUsd: 0.25 },
				{ id: "b", status: "completed", startedAt: today, totalCostUsd: 0.5 },
				{ id: "c", status: "completed", startedAt: yesterday, totalCostUsd: 9 },
			],
			new Set(),
			NOW,
		);
		expect(out.todaySpendUsd).toBeCloseTo(0.75);
	});
});

describe("formatTodaySpend", () => {
	it("shows $0.00 when nothing was spent or the amount is unknown", () => {
		expect(formatTodaySpend(0)).toBe("$0.00 today");
		expect(formatTodaySpend(Number.NaN)).toBe("$0.00 today");
	});
	it("formats dollars and tiny amounts as an estimate", () => {
		expect(formatTodaySpend(0.754)).toBe("about $0.75 today");
		expect(formatTodaySpend(0.004)).toBe("about <$0.01 today");
	});
});
