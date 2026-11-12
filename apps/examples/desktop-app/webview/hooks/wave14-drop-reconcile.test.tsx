// @vitest-environment jsdom
//
// Wave 14, item 8: after the connection drops during a local run, the outcome
// is "unknown", not "failed", until the helper has been asked for the real
// status, transcript and queue (guarded by session and turn).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatSession } from "./use-chat-session";

const { invokeMock, subscribeMock, transport } = vi.hoisted(() => ({
	invokeMock: vi.fn(),
	subscribeMock: vi.fn(
		(_eventName: string, _handler: (payload: unknown) => void) => () => undefined,
	),
	transport: { handler: null as null | ((state: string) => void) },
}));

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: {
		getTransportError: vi.fn(() => null),
		getTransportState: vi.fn(() => "connected"),
		invoke: invokeMock,
		subscribe: subscribeMock,
		subscribeTransportState: vi.fn((handler: (state: string) => void) => {
			transport.handler = handler;
			handler("connected");
			return () => {
				transport.handler = null;
			};
		}),
	},
}));

let container: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useChatSession>;
let helperStatus: string;
let helperMessages: unknown[];
let helperQueue: unknown[];
let sendShouldDrop: boolean;
const calls: string[] = [];

function HookHarness() {
	current = useChatSession("local");
	return null;
}

beforeEach(async () => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	if (typeof window.localStorage.clear !== "function") {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: window.sessionStorage,
		});
	}
	window.localStorage.clear();
	helperStatus = "running";
	helperMessages = [];
	helperQueue = [];
	sendShouldDrop = true;
	calls.length = 0;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	invokeMock.mockReset();
	subscribeMock.mockClear();
	invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
		calls.push(command);
		if (command === "get_process_context") {
			return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
		}
		if (command === "chat_session_command") {
			const request = args?.request as { action?: string } | undefined;
			if (request?.action === "start") return { sessionId: "s-1", workspaceRoot: "/w", cwd: "/w" };
			if (request?.action === "send" && sendShouldDrop) {
				throw new Error("Desktop backend transport closed");
			}
			return { ok: true, promptsInQueue: helperQueue };
		}
		if (command === "get_discovered_session") return { status: helperStatus };
		if (command === "read_session_messages") return helperMessages;
		if (command === "poll_tool_approvals") return [];
		if (command === "poll_ask_questions") return [];
		return [];
	});
	await act(async () => root.render(<HookHarness />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

async function dropDuringSend() {
	await act(async () => {
		await current.sendPrompt("edit the files");
	});
}

describe("wave 14, item 8: a dropped connection is an unknown outcome until the helper answers", () => {
	it("shows 'outcome unknown', not failed, after the connection drops mid-run", async () => {
		await dropDuringSend();
		expect(current.status).not.toBe("error");
		expect(current.status).not.toBe("failed");
		expect(current.outcomeUnknown).toBe(true);
		expect(current.messages.some((m) => m.role === "error")).toBe(false);
	});

	it("on reconnect, asks the helper for status, transcript and queue and uses its answer", async () => {
		await dropDuringSend();
		helperStatus = "completed";
		helperMessages = [
			{ id: "u-h", sessionId: "s-1", role: "user", content: "edit the files", createdAt: 1 },
			{ id: "a-h", sessionId: "s-1", role: "assistant", content: "All edited.", createdAt: 2 },
		];
		calls.length = 0;
		await act(async () => transport.handler?.("reconnecting"));
		await act(async () => transport.handler?.("connected"));
		await act(async () => {
			for (let i = 0; i < 10; i += 1) await Promise.resolve();
		});
		expect(calls).toEqual(expect.arrayContaining(["get_discovered_session", "read_session_messages"]));
		expect(current.outcomeUnknown).toBe(false);
		expect(current.status).toBe("completed");
		expect(current.messages.some((m) => m.content === "All edited.")).toBe(true);
	});

	it("a helper that says the run is still going keeps the run shown as running", async () => {
		await dropDuringSend();
		helperStatus = "running";
		await act(async () => transport.handler?.("reconnecting"));
		await act(async () => transport.handler?.("connected"));
		await act(async () => {
			for (let i = 0; i < 10; i += 1) await Promise.resolve();
		});
		expect(current.status).toBe("running");
		expect(current.outcomeUnknown).toBe(false);
	});

	it("an answer for a session that was reset in the meantime is not applied", async () => {
		await dropDuringSend();
		helperStatus = "completed";
		helperMessages = [
			{ id: "a-h", sessionId: "s-1", role: "assistant", content: "Old session text", createdAt: 2 },
		];
		await act(async () => {
			await current.reset();
		});
		await act(async () => transport.handler?.("reconnecting"));
		await act(async () => transport.handler?.("connected"));
		await act(async () => {
			for (let i = 0; i < 10; i += 1) await Promise.resolve();
		});
		expect(current.messages.some((m) => m.content === "Old session text")).toBe(false);
		expect(current.outcomeUnknown).toBe(false);
	});
});
