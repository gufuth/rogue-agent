import { describe, expect, it } from "vitest";
import { needsYouEntries } from "@/lib/needs-you";

describe("needsYouEntries", () => {
	const threads = [
		{ id: "old", status: "completed", startedAt: "2026-11-01T10:00:00Z" },
		{ id: "new", status: "completed", startedAt: "2026-11-05T10:00:00Z" },
		{ id: "bad", status: "failed", startedAt: "2026-11-02T10:00:00Z" },
		{ id: "seen", status: "completed", startedAt: "2026-11-05T11:00:00Z" },
		{ id: "live", status: "running", startedAt: "2026-11-05T12:00:00Z" },
	];
	it("puts failures first, then unread finished runs newest first", () => {
		const out = needsYouEntries(threads, new Set(["old", "new", "live"]));
		expect(out.map((e) => e.thread.id)).toEqual(["bad", "new", "old"]);
		expect(out[0].reason).toBe("failed");
	});
	it("ignores sessions that were already opened", () => {
		expect(needsYouEntries(threads, new Set()).map((e) => e.thread.id)).toEqual([
			"bad",
		]);
	});
	it("respects the limit", () => {
		expect(needsYouEntries(threads, new Set(["old", "new"]), 1)).toHaveLength(1);
	});
});
