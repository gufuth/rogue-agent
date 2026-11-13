// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { agentStatusCopy } from "@/components/rogue-mascot/agent-status";
import { formatSpendToday } from "@/lib/routing/spend-today";
import {
	PANE_MIN_WINDOW_PX,
	paneOpenSnapshot,
	setProgressPaneOpen,
} from "./progress-pane-state";
import { toolPlainName } from "./tool-plain-names";
import { WELCOME_PLACEHOLDER } from "./welcome-hint";

const width = (value: number) =>
	Object.defineProperty(window, "innerWidth", { configurable: true, value });

// Wave 29: wording and layout fixes from the blind look-and-feel audit.

describe("wave 29, item 1: the start-screen hint is plain", () => {
	it("has no #PRs or /commands words", () => {
		expect(WELCOME_PLACEHOLDER).toBe(
			"Ask me to make changes, attach files, or type / for shortcuts.",
		);
		expect(WELCOME_PLACEHOLDER).not.toMatch(/#PR|commands/i);
	});
});

describe("wave 29, item 3: tools get a plain name", () => {
	it("names the common built-in tools in plain words", () => {
		expect(toolPlainName("fetch_web_content")).toBe("Read a web page");
		expect(toolPlainName("run_commands")).toBe("Run commands");
		expect(toolPlainName("read_files")).toBe("Read files");
		expect(toolPlainName("search_codebase")).toBe("Search the project");
	});

	it("turns an unknown code name into spaced words and never returns it empty", () => {
		expect(toolPlainName("do_the_thing")).toBe("Do the thing");
		expect(toolPlainName("")).toBe("");
	});
});

describe("wave 29, item 4: the error card only points above when something is above", () => {
	it("does not point at something above when nothing is shown", () => {
		const copy = agentStatusCopy("error");
		expect(copy?.detail).not.toMatch(/shown above/i);
		expect(copy?.detail).toMatch(/did not finish/i);
	});

	it("says what happened is shown above when an error really is above", () => {
		const copy = agentStatusCopy("error", { errorShownAbove: true });
		expect(copy?.detail).toMatch(/shown above/i);
	});

	it("keeps the banner wording when recovery is in the banner", () => {
		const copy = agentStatusCopy("error", {
			recoveryInBanner: true,
			errorShownAbove: false,
		});
		expect(copy?.detail).toContain("Choose how to continue");
	});
});

describe("wave 29, item 5: the side pane stays closed on a narrow window", () => {
	beforeEach(() => {
		window.localStorage.clear();
	});

	it("opens by itself only from 1000 px", () => {
		expect(PANE_MIN_WINDOW_PX).toBe(1000);
		width(1000);
		expect(paneOpenSnapshot()).toBe(true);
		width(900);
		expect(paneOpenSnapshot()).toBe(false);
	});

	it("a remembered open choice does not squeeze a narrow window", () => {
		width(1300);
		setProgressPaneOpen(true);
		expect(paneOpenSnapshot()).toBe(true);
		width(900);
		expect(paneOpenSnapshot()).toBe(false);
	});

	it("the person can still open it on a narrow window, and that is not remembered for wide ones", () => {
		width(900);
		setProgressPaneOpen(true);
		expect(paneOpenSnapshot()).toBe(true);
		width(1300);
		// nothing was saved from the narrow window, so the wide default applies
		expect(window.localStorage.getItem("ra.progressPane.open")).toBeNull();
		expect(paneOpenSnapshot()).toBe(true);
	});
});

describe("wave 29, item 6: the spend readout is plain", () => {
	it("says what was spent against the daily limit", () => {
		expect(formatSpendToday({ todayUsd: 0.011 }, 20)).toBe(
			"Spent today: $0.011 of $20",
		);
	});

	it("says just what was spent when there is no limit", () => {
		expect(formatSpendToday({ todayUsd: 0.011 })).toBe("Spent today: $0.011");
	});

	it("keeps cents on a limit that has them", () => {
		expect(formatSpendToday({ todayUsd: 1.5 }, 7.5)).toBe(
			"Spent today: $1.50 of $7.50",
		);
	});
});
