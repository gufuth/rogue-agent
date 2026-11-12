// @vitest-environment jsdom
//
// Wave 13, item 20: when reading a session's usage fails, the row must say the
// figure is unknown. It used to be saved as 0 tokens and $0, which reads as
// "this session was free".

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionHistory } from "./use-session-history";

const { invokeMock, subscribeMock } = vi.hoisted(() => ({
	invokeMock: vi.fn(),
	subscribeMock: vi.fn(() => () => undefined),
}));

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: invokeMock, subscribe: subscribeMock },
}));

let container: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useSessionHistory>;
let usageReads: number;
let failUsage: boolean;

function HookHarness() {
	current = useSessionHistory({});
	return null;
}

async function flush(ms = 1) {
	await act(async () => {
		vi.advanceTimersByTime(ms);
		await Promise.resolve();
	});
}
async function settle() {
	for (let i = 0; i < 10; i += 1) await flush();
}

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.useFakeTimers();
	usageReads = 0;
	failUsage = true;
	invokeMock.mockReset();
	invokeMock.mockImplementation(async (command: string, args?: { maxMessages?: number }) => {
		if (command === "list_discovered_sessions") {
			return [
				{
					sessionId: "session-0",
					environmentId: "local",
					status: "completed",
					provider: "cline",
					model: "m",
					cwd: "/w",
					workspaceRoot: "/w",
					startedAt: "2026-07-20T10:00:00.000Z",
					endedAt: "2026-07-20T11:00:00.000Z",
				},
			];
		}
		if (command === "read_session_messages") {
			if (args?.maxMessages === 1200) {
				usageReads += 1;
				if (failUsage) throw new Error("read failed");
				return [
					{
						id: "m1",
						role: "assistant",
						content: "done",
						meta: { inputTokens: 40, outputTokens: 5, totalCost: 0.02 },
					},
				];
			}
			return [
				{ id: "m0", role: "assistant", content: "hi", meta: { inputTokens: 0, outputTokens: 0, totalCost: 0 } },
			];
		}
		return [];
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("wave 13, item 20: a failed usage read is unknown, not zero", () => {
	it("leaves the figures empty and flags the row, and does not re-read on every pass", async () => {
		await act(async () => root.render(<HookHarness />));
		await settle();
		await flush(800);
		await settle();
		expect(usageReads).toBeGreaterThan(0);
		const thread = current.threads[0];
		expect(thread.inputTokens).toBeUndefined();
		expect(thread.totalCostUsd).toBeUndefined();
		expect(thread.usageUnavailable).toBe(true);
		const reads = usageReads;
		await flush(800);
		await settle();
		expect(usageReads).toBe(reads);
	});

	it("a later good read replaces the unknown with the real figures", async () => {
		await act(async () => root.render(<HookHarness />));
		await settle();
		await flush(800);
		await settle();
		expect(current.threads[0].usageUnavailable).toBe(true);
		failUsage = false;
		await act(async () => current.requestUsage([current.threads[0].id]));
		await flush(800);
		await settle();
		expect(current.threads[0]).toMatchObject({ inputTokens: 40, totalCostUsd: 0.02 });
		expect(current.threads[0].usageUnavailable).toBeFalsy();
	});
});
