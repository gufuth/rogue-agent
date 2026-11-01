// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DAY_CAP,
	decayChance,
	freshPacing,
	localDay,
	noteWorkspaceRun,
	PACING_KEY,
	type PacingState,
	quipAllowed,
	RESET_AFTER_MS,
	readPacing,
	recordQuip,
	resetPacingForTests,
	SESSION_CAP,
	SPACING_MS,
	WARMUP_CALLS,
	WARMUP_MS,
	writePacing,
} from "./flavor-pacing";

const t0 = new Date(2026, 10, 1, 12, 0, 0).getTime();
const always = () => 0;
const never = () => 0.999;
const ask = (
	state: PacingState,
	overrides: Partial<Parameters<typeof quipAllowed>[1]> = {},
	random = always,
) =>
	quipAllowed(
		state,
		{ sessionId: "s1", id: "S27-01", now: t0, scheduled: false, ...overrides },
		random,
	);

afterEach(() => {
	resetPacingForTests();
	vi.restoreAllMocks();
});

describe("session pacing", () => {
	it("shows each id once per session", () => {
		const state = recordQuip(freshPacing(t0), { sessionId: "s1", id: "S27-01", now: t0 });
		expect(ask(state, { now: t0 + SPACING_MS * 3 })).toBe(false);
		expect(ask(state, { now: t0 + SPACING_MS * 3, sessionId: "s2" })).toBe(true);
	});
	it("keeps two lines in a session at least 90 s apart, by display time", () => {
		const state = recordQuip(freshPacing(t0), { sessionId: "s1", id: "S25-01", now: t0 });
		expect(ask(state, { now: t0 + SPACING_MS - 1 })).toBe(false);
		expect(ask(state, { now: t0 + SPACING_MS })).toBe(true);
	});
	it("allows at most two lines per session", () => {
		expect(SESSION_CAP).toBe(2);
		let state = recordQuip(freshPacing(t0), { sessionId: "s1", id: "S25-01", now: t0 });
		state = recordQuip(state, { sessionId: "s1", id: "S26-01", now: t0 + SPACING_MS });
		expect(ask(state, { now: t0 + SPACING_MS * 5 })).toBe(false);
	});
	it("never shows in a scheduled run", () => {
		expect(ask(freshPacing(t0), { scheduled: true })).toBe(false);
	});
});

describe("warm-up", () => {
	it("waits 45 s from the run's start and 3 completed tool calls", () => {
		expect(WARMUP_MS).toBe(45_000);
		expect(WARMUP_CALLS).toBe(3);
		const state = freshPacing(t0);
		const start = t0 - WARMUP_MS;
		expect(ask(state, { warmup: { runStartedAt: start, completedCalls: 3 } })).toBe(true);
		expect(ask(state, { warmup: { runStartedAt: start + 1, completedCalls: 3 } })).toBe(false);
		expect(ask(state, { warmup: { runStartedAt: start, completedCalls: 2 } })).toBe(false);
		expect(ask(state, { warmup: { runStartedAt: Number.NaN, completedCalls: 9 } })).toBe(false);
	});
});

describe("daily cap", () => {
	it("allows five lines a day across the app, then none until tomorrow", () => {
		expect(DAY_CAP).toBe(5);
		let state = freshPacing(t0);
		for (let index = 0; index < DAY_CAP; index++) {
			state = recordQuip(state, { sessionId: `s${index}`, id: `X${index}`, now: t0 + index });
		}
		expect(ask(state, { sessionId: "other", id: "new" })).toBe(false);
		const tomorrow = t0 + 24 * 60 * 60 * 1000;
		expect(localDay(tomorrow)).not.toBe(localDay(t0));
		expect(ask(state, { sessionId: "other", id: "new", now: tomorrow })).toBe(true);
	});
});

describe("decay ladder", () => {
	it("follows 1-3 always, 4-10 one in three, 11-25 one in eight, 26+ one in twenty", () => {
		expect([1, 2, 3].map((n) => decayChance(n, false))).toEqual([1, 1, 1]);
		expect(decayChance(4, false)).toBeCloseTo(1 / 3);
		expect(decayChance(10, false)).toBeCloseTo(1 / 3);
		expect(decayChance(11, false)).toBeCloseTo(1 / 8);
		expect(decayChance(25, false)).toBeCloseTo(1 / 8);
		expect(decayChance(26, false)).toBeCloseTo(1 / 20);
		expect(decayChance(10_000, false)).toBeGreaterThan(0);
	});
	it("Ian's favourites always show for views 1-5, then the same ladder", () => {
		expect([1, 2, 3, 4, 5].map((n) => decayChance(n, true))).toEqual([1, 1, 1, 1, 1]);
		expect(decayChance(6, true)).toBeCloseTo(1 / 3);
		expect(decayChance(26, true)).toBeCloseTo(1 / 20);
	});
	it("rolls the chance against lifetime views per id", () => {
		const state = { ...freshPacing(t0), views: { "S27-01": 3 } };
		expect(ask(state, {}, () => 0.3)).toBe(true);
		expect(ask(state, {}, () => 0.34)).toBe(false);
		const favourite = { ...freshPacing(t0), views: { "S29-01": 4 } };
		expect(ask(favourite, { id: "S29-01" }, never)).toBe(true);
	});
	it("resets lifetime views after 21 days with no line shown", () => {
		let state = freshPacing(t0);
		state = { ...state, views: { "S27-01": 40 }, lastShownAt: t0 };
		expect(ask(state, { now: t0 + 1000 }, never)).toBe(false);
		expect(ask(state, { now: t0 + RESET_AFTER_MS + 1 }, never)).toBe(true);
	});
});

describe("storage", () => {
	it("persists to localStorage and reads it back", () => {
		writePacing(recordQuip(freshPacing(t0), { sessionId: "s1", id: "S25-01", now: t0 }));
		expect(JSON.parse(window.localStorage.getItem(PACING_KEY) ?? "{}").dayCount).toBe(1);
		expect(readPacing(t0).views["S25-01"]).toBe(1);
	});
	it("keeps counting in memory when storage is blocked", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		writePacing(recordQuip(freshPacing(t0), { sessionId: "s1", id: "S25-01", now: t0 }));
		expect(readPacing(t0).views["S25-01"]).toBe(1);
		writePacing(recordQuip(readPacing(t0), { sessionId: "s1", id: "S26-01", now: t0 + 1 }));
		expect(readPacing(t0).dayCount).toBe(2);
	});
	it("survives a getItem that throws", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		expect(readPacing(t0).dayCount).toBe(0);
	});
	it("ignores a corrupt record", () => {
		window.localStorage.setItem(PACING_KEY, "{not json");
		expect(readPacing(t0).dayCount).toBe(0);
		window.localStorage.setItem(PACING_KEY, JSON.stringify({ v: 9 }));
		expect(readPacing(t0).dayCount).toBe(0);
	});
	it("stores no transcript text, only ids and times", () => {
		writePacing(recordQuip(freshPacing(t0), { sessionId: "s1", id: "S25-01", now: t0 }));
		const raw = window.localStorage.getItem(PACING_KEY) ?? "";
		expect(raw).not.toMatch(/paperwork|alibi|Checking/);
	});
	it("knows the first run of a workspace", () => {
		expect(noteWorkspaceRun("C:/repo", t0)).toBe(true);
		expect(noteWorkspaceRun("C:/repo", t0)).toBe(false);
		expect(noteWorkspaceRun("C:/other", t0)).toBe(true);
		expect(noteWorkspaceRun("  ", t0)).toBe(false);
	});
});
