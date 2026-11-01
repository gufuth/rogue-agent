import { describe, expect, it } from "vitest";
import {
	anyScheduleEnabled,
	pickSignoffLine,
	SIGNOFF_PLAIN,
	SIGNOFF_QUIP,
	SIGNOFF_SCHEDULED,
} from "./signoff-overlay";

describe("sign-off lines (copy decisions v3)", () => {
	it("keeps the wording exactly, factual line first", () => {
		expect(SIGNOFF_PLAIN).toEqual({ title: "Closing the app.", detail: null });
		expect(SIGNOFF_QUIP).toEqual({
			title: "Closing the app.",
			detail: "I'll see myself out.",
		});
		expect(SIGNOFF_SCHEDULED).toEqual({
			title: "Closing Rogue Agent.",
			detail: "Scheduled runs won't start while it's closed.",
		});
	});
	it("drops S17-04 and S17-06", () => {
		for (const line of [SIGNOFF_PLAIN, SIGNOFF_QUIP, SIGNOFF_SCHEDULED]) {
			const text = `${line.title} ${line.detail ?? ""}`;
			expect(text).not.toMatch(/end of shift|closing up|more work|I'm out/i);
		}
	});
	it("quips at most once a day", () => {
		expect(pickSignoffLine({ scheduleActive: false, quipShownToday: false })).toBe(
			SIGNOFF_QUIP,
		);
		expect(pickSignoffLine({ scheduleActive: false, quipShownToday: true })).toBe(
			SIGNOFF_PLAIN,
		);
	});
	it("is always plain, with the schedule fact, while any schedule is on", () => {
		expect(pickSignoffLine({ scheduleActive: true, quipShownToday: false })).toBe(
			SIGNOFF_SCHEDULED,
		);
		expect(pickSignoffLine({ scheduleActive: true, quipShownToday: true })).toBe(
			SIGNOFF_SCHEDULED,
		);
	});
	it("never quips when the schedule list is unknown or character lines are off", () => {
		expect(pickSignoffLine({ scheduleActive: null, quipShownToday: false })).toBe(
			SIGNOFF_PLAIN,
		);
		expect(
			pickSignoffLine({
				scheduleActive: false,
				quipShownToday: false,
				characterLines: false,
			}),
		).toBe(SIGNOFF_PLAIN);
	});
	it("reads an enabled schedule from list_routine_schedules", () => {
		expect(anyScheduleEnabled({ schedules: [{ enabled: false }, { enabled: true }] })).toBe(true);
		expect(anyScheduleEnabled({ schedules: [{ enabled: false }] })).toBe(false);
		expect(anyScheduleEnabled({ schedules: [] })).toBe(false);
		expect(anyScheduleEnabled(null)).toBe(false);
		expect(anyScheduleEnabled({})).toBe(false);
	});
});
