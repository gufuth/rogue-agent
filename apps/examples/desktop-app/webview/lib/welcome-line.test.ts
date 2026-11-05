// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
	ALL_WELCOME_LINES,
	localDay,
	pickWelcomeLine,
	poolFor,
	resetWelcomeLineForTests,
	WELCOME_KEY,
	WELCOME_POOLS,
	welcomeLineForToday,
} from "./welcome-line";

const noon = (iso: string) => new Date(`${iso}T12:00:00`);

beforeEach(() => {
	resetWelcomeLineForTests();
});

describe("welcome line bank", () => {
	it("has unique ids and 25 lines, all plain ASCII and at most 12 words", () => {
		const ids = ALL_WELCOME_LINES.map((line) => line.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ids).toHaveLength(25);
		for (const line of ALL_WELCOME_LINES) {
			expect(line.text).toMatch(/^[\x20-\x7e]+$/);
			expect(line.text.split(/\s+/).length).toBeLessThanOrEqual(12);
		}
	});
});

describe("poolFor", () => {
	it("uses the first-opening pool when nothing is stored", () => {
		expect(poolFor(null, noon("2026-11-04"))).toBe(WELCOME_POOLS.FIRST);
	});

	it("uses the normal pool for a recent return", () => {
		const previous = { date: "2026-11-03", id: "W-RETURN-02" };
		expect(poolFor(previous, noon("2026-11-04"))).toBe(WELCOME_POOLS.RETURN);
	});

	it("uses the long-gap line after seven days", () => {
		const previous = { date: "2026-10-28", id: "W-RETURN-02" };
		expect(poolFor(previous, noon("2026-11-04"))).toBe(WELCOME_POOLS.LONG);
		const six = { date: "2026-10-29", id: "W-RETURN-02" };
		expect(poolFor(six, noon("2026-11-04"))).toBe(WELCOME_POOLS.RETURN);
	});

	it("uses the late line after 11 pm and the normal pool before 7 am", () => {
		const previous = { date: "2026-11-03", id: "W-RETURN-02" };
		expect(poolFor(previous, new Date("2026-11-04T23:30:00"))).toBe(
			WELCOME_POOLS.LATE,
		);
		expect(poolFor(previous, new Date("2026-11-04T05:30:00"))).toBe(
			WELCOME_POOLS.RETURN,
		);
	});
});

describe("pickWelcomeLine", () => {
	it("never repeats the previous line, even from a special pool", () => {
		const previous = { date: "2026-10-01", id: "W-LONG-01" };
		const line = pickWelcomeLine(previous, noon("2026-11-04"), 0);
		expect(line.id).not.toBe("W-LONG-01");
		expect(WELCOME_POOLS.RETURN.map((l) => l.id)).toContain(line.id);

		const late = { date: "2026-11-03", id: "W-LATE-02" };
		const lateLine = pickWelcomeLine(late, new Date("2026-11-04T23:40:00"), 0);
		expect(lateLine.id).not.toBe("W-LATE-02");
	});

	it("never repeats the previous normal line for any random value", () => {
		for (const prev of WELCOME_POOLS.RETURN) {
			for (const random of [0, 0.25, 0.5, 0.75, 0.999999]) {
				const line = pickWelcomeLine(
					{ date: "2026-11-03", id: prev.id },
					noon("2026-11-04"),
					random,
				);
				expect(line.id).not.toBe(prev.id);
			}
		}
	});
});

describe("welcomeLineForToday", () => {
	it("keeps the same line for the whole day", () => {
		const first = welcomeLineForToday(noon("2026-11-04"), () => 0);
		const second = welcomeLineForToday(noon("2026-11-04"), () => 0.9);
		expect(second.id).toBe(first.id);
		expect(first.id.startsWith("W-FIRST")).toBe(true);
	});

	it("changes line on the next day and never shows the same one twice running", () => {
		let day = new Date("2026-11-01T12:00:00");
		let previousId = welcomeLineForToday(day, () => 0).id;
		for (let i = 0; i < 60; i++) {
			day = new Date(day.getTime() + 86_400_000);
			const id = welcomeLineForToday(day, () => (i * 0.37) % 1).id;
			expect(id).not.toBe(previousId);
			previousId = id;
		}
	});

	it("records the date and id", () => {
		const line = welcomeLineForToday(noon("2026-11-04"), () => 0);
		expect(JSON.parse(window.localStorage.getItem(WELCOME_KEY) ?? "{}")).toEqual(
			{ date: localDay(noon("2026-11-04")), id: line.id },
		);
	});

	it("ignores a corrupt record and starts over", () => {
		window.localStorage.setItem(WELCOME_KEY, "{not json");
		const line = welcomeLineForToday(noon("2026-11-04"), () => 0);
		expect(line.id.startsWith("W-FIRST")).toBe(true);
	});
});
