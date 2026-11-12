import { describe, expect, it } from "vitest";
import { paneSessionForThread } from "./desktop-app-state";
import { lookupSessionByRef, sessionKey } from "./session-identity";

describe("wave 14, item 19: the live record is found by its session key", () => {
	const record = {
		sessionId: "s-1",
		status: "completed" as const,
		provider: "openrouter",
		model: "m",
		cwd: "/w",
		workspaceRoot: "/w",
		environmentId: "local",
		startedAt: "2026-11-11T00:00:00.000Z",
	};
	const byKey = new Map([[sessionKey(record), record]]);

	it("a raw session id misses the map (the old lookup)", () => {
		expect(byKey.get("s-1")).toBeUndefined();
	});

	it("lookupSessionByRef finds the record, so the pane is not given a fake running one", () => {
		const found = lookupSessionByRef(byKey, { sessionId: "s-1", environmentId: "local" });
		expect(found).toBe(record);
		const pane = paneSessionForThread(
			{
				id: "t",
				sessionId: "s-1",
				environmentId: "local",
				hasStarted: true,
			} as never,
			found,
		);
		expect(pane?.status).toBe("completed");
		expect(pane?.model).toBe("m");
	});
});
