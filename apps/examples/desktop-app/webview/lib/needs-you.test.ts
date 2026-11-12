import { describe, expect, it } from "vitest";
import { needsYouEntries, needsYouReason } from "@/lib/needs-you";

describe("needsYouEntries (wave 8, item 7)", () => {
	const now = Date.parse("2026-11-05T13:00:00Z");
	const threads = [
		{ id: "old", status: "completed", startedAt: "2026-11-01T10:00:00Z" },
		{ id: "new", status: "completed", startedAt: "2026-11-05T10:00:00Z" },
		{ id: "bad", status: "failed", startedAt: "2026-11-05T09:00:00Z" },
		{ id: "stale-bad", status: "failed", startedAt: "2026-11-02T10:00:00Z" },
		{ id: "live", status: "running", startedAt: "2026-11-05T12:00:00Z" },
		{ id: "asking", status: "running", startedAt: "2026-11-05T11:00:00Z" },
	];

	it("lists a recent failure, and never a finished run just because nobody opened it", () => {
		const out = needsYouEntries(threads, new Set(["old", "new", "live"]), 8, now);
		expect(out.map((e) => e.thread.id)).toEqual(["bad"]);
		expect(out[0].reason).toBe("failed");
	});

	it("drops a failure that is more than a day old", () => {
		expect(needsYouReason(threads[3] as never, now)).toBeNull();
	});

	it("lists a session whose approval or question is open, first", () => {
		const out = needsYouEntries(threads, new Set(), 8, now, new Set(["asking"]));
		expect(out.map((e) => [e.thread.id, e.reason])).toEqual([
			["asking", "waiting"],
			["bad", "failed"],
		]);
	});

	it("respects the limit", () => {
		expect(needsYouEntries(threads, new Set(), 1, now, new Set(["asking"]))).toHaveLength(1);
	});
});
