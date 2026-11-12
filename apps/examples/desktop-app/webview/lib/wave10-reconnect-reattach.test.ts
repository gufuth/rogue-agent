import { describe, expect, it } from "vitest";
import { shouldShowBootScreen } from "./connection-gate";
import { paneSessionForThread, type DesktopThread } from "./desktop-app-state";
import type { SessionHistoryItem } from "./session-history";

const live: SessionHistoryItem = {
	sessionId: "s-1",
	status: "running",
	provider: "openrouter",
	model: "m",
	cwd: "/w",
	workspaceRoot: "/w",
	environmentId: "local",
	startedAt: "2026-11-11T10:00:00Z",
};

describe("wave 10, item 7: reconnecting keeps the screen", () => {
	it("shows the boot screen only until the app has been ready once", () => {
		expect(shouldShowBootScreen({ ready: false, everReady: false })).toBe(true);
		expect(shouldShowBootScreen({ ready: true, everReady: false })).toBe(false);
		// A later connection drop keeps the transcript and the Stop control.
		expect(shouldShowBootScreen({ ready: false, everReady: true })).toBe(false);
	});
});

describe("wave 10, item 7: going back reattaches to the running task", () => {
	const started: DesktopThread = {
		id: "thread_1",
		environmentId: "local",
		hasStarted: true,
		sessionId: "s-1",
	};

	it("a task started in this window is reattached from its live record on return", () => {
		expect(paneSessionForThread(started, live)?.sessionId).toBe("s-1");
	});

	it("still reattaches when the history list has not caught up yet", () => {
		const pane = paneSessionForThread(started, undefined);
		expect(pane?.sessionId).toBe("s-1");
		expect(pane?.environmentId).toBe("local");
		expect(pane?.status).toBe("running");
	});

	it("keeps the opened history session as it is", () => {
		const opened: DesktopThread = { ...started, historySession: live };
		expect(paneSessionForThread(opened, undefined)).toBe(live);
	});

	it("resets only a genuinely unstarted draft", () => {
		expect(
			paneSessionForThread({ id: "thread_2", environmentId: "local" }, undefined),
		).toBeUndefined();
		// Started but never bound to a session: nothing to reattach to.
		expect(
			paneSessionForThread(
				{ id: "thread_3", environmentId: "local", hasStarted: true },
				undefined,
			),
		).toBeUndefined();
	});
});
