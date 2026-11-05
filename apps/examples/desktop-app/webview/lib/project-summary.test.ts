import { describe, expect, it } from "vitest";
import { formatTodaySpend, summarizeProject } from "@/lib/project-summary";

const NOW = new Date("2026-11-05T15:00:00").getTime();
const today = new Date("2026-11-05T09:00:00").toISOString();
const yesterday = new Date("2026-11-04T09:00:00").toISOString();

describe("summarizeProject", () => {
	it("counts unread and failed sessions as needing you", () => {
		const out = summarizeProject(
			[
				{ id: "a", status: "completed", startedAt: today },
				{ id: "b", status: "failed", startedAt: today },
				{ id: "c", status: "completed", startedAt: today },
			],
			new Set(["a"]),
			NOW,
		);
		expect(out.needsYou).toBe(2);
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
	it("says nothing when nothing was spent", () => {
		expect(formatTodaySpend(0)).toBe("");
	});
	it("formats dollars and tiny amounts", () => {
		expect(formatTodaySpend(0.754)).toBe("$0.75 today");
		expect(formatTodaySpend(0.004)).toBe("<$0.01 today");
	});
});
