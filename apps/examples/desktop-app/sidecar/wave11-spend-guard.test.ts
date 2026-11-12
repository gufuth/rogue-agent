// Wave 11, item 10: the helper checks the daily limit itself before the paid
// requests that start inside it: compaction and team (subagent) starts. The
// webview mirrors its limit and today's spend to the helper; the helper never
// guesses a limit it was not given.
import { afterEach, describe, expect, it } from "vitest";
import { rewriteDesktopTeamPrompt } from "./chat-session";
import {
	clearSpendGuard,
	setSpendGuard,
	spendGuardBlock,
} from "./spend-guard";

const day = (d: Date) =>
	`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

afterEach(() => clearSpendGuard());

describe("wave 11, item 10: helper-side daily limit", () => {
	it("does not block when no limit was ever given", () => {
		expect(spendGuardBlock()).toBeUndefined();
	});

	it("does not block under the limit or when the limit is removed", () => {
		setSpendGuard({ day: day(new Date()), todayUsd: 4, dailyLimitUsd: 20 });
		expect(spendGuardBlock()).toBeUndefined();
		setSpendGuard({ day: day(new Date()), todayUsd: 400, dailyLimitUsd: null });
		expect(spendGuardBlock()).toBeUndefined();
	});

	it("blocks at or over the limit with a plain message", () => {
		setSpendGuard({ day: day(new Date()), todayUsd: 20, dailyLimitUsd: 20 });
		const message = spendGuardBlock();
		expect(message).toContain("$20.00");
		expect(message).toContain("daily limit");
		expect(message).toContain("Settings");
	});

	it("ignores yesterday's total", () => {
		const yesterday = new Date(Date.now() - 36 * 3600 * 1000);
		setSpendGuard({ day: day(yesterday), todayUsd: 99, dailyLimitUsd: 20 });
		expect(spendGuardBlock()).toBeUndefined();
	});

	it("rejects malformed input instead of storing it", () => {
		expect(() =>
			setSpendGuard({ day: "x", todayUsd: Number.NaN, dailyLimitUsd: 20 }),
		).toThrow();
		expect(() =>
			setSpendGuard({ day: "x", todayUsd: 1, dailyLimitUsd: -1 }),
		).toThrow();
	});

	it("a /team start is refused at the limit and allowed under it", () => {
		const available = { mode: "act", disabledTools: new Set<string>() } as const;
		setSpendGuard({ day: day(new Date()), todayUsd: 25, dailyLimitUsd: 20 });
		expect(() => rewriteDesktopTeamPrompt("/team fix it", available)).toThrow(
			/daily limit/,
		);
		setSpendGuard({ day: day(new Date()), todayUsd: 1, dailyLimitUsd: 20 });
		expect(rewriteDesktopTeamPrompt("/team fix it", available)).toContain("fix it");
	});
});
