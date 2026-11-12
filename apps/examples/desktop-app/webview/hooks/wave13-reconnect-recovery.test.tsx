// @vitest-environment jsdom
//
// Wave 13, item 11: approvals and questions waiting in the helper are read
// again when the connection comes back; live events are not replayed.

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
let pendingApprovals: unknown[] = [];
let pendingQuestions: unknown[] = [];

function HookHarness() {
	current = useChatSession("local");
	return null;
}

function handlerFor(eventName: string): (payload: unknown) => void {
	const handler = subscribeMock.mock.calls.find(([name]) => name === eventName)?.[1];
	expect(handler).toBeDefined();
	return handler as (payload: unknown) => void;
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
	pendingApprovals = [];
	pendingQuestions = [];
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	invokeMock.mockReset();
	subscribeMock.mockClear();
	invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
		if (command === "get_process_context") {
			return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
		}
		if (command === "chat_session_command") {
			const request = args?.request as { action?: string } | undefined;
			if (request?.action === "start") return { sessionId: "s-1" };
			return { ok: true, promptsInQueue: [] };
		}
		if (command === "poll_tool_approvals") return pendingApprovals;
		if (command === "poll_ask_questions") return pendingQuestions;
		return [];
	});
	await act(async () => root.render(<HookHarness />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

describe("wave 13, item 11: pending cards come back after a dropped connection", () => {
	it("an approval and a question that arrived while the link was down show up on reconnect", async () => {
		await act(async () => current.start(current.config));
		expect(current.pendingToolApprovals).toHaveLength(0);
		// The link drops; the helper gets a request nobody hears about.
		await act(async () => transport.handler?.("connecting"));
		pendingApprovals = [{ requestId: "a1", sessionId: "s-1", toolName: "run_commands" }];
		pendingQuestions = [
			{ requestId: "q1", sessionId: "s-1", question: "Which one?", options: ["a", "b"] },
		];
		await act(async () => transport.handler?.("connected"));
		await act(async () => {
			await Promise.resolve();
		});
		expect(current.pendingToolApprovals).toHaveLength(1);
		expect(current.pendingAskQuestions).toHaveLength(1);
	});

	it("a live event that lands while the re-read is in flight is not overwritten by the older answer", async () => {
		await act(async () => current.start(current.config));
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
			if (command === "poll_tool_approvals") {
				await gate;
				return []; // older answer: nothing pending
			}
			if (command === "poll_ask_questions") return [];
			const request = args?.request as { action?: string } | undefined;
			if (command === "chat_session_command" && request?.action === "start") {
				return { sessionId: "s-1" };
			}
			return { ok: true, promptsInQueue: [] };
		});
		await act(async () => transport.handler?.("connecting"));
		await act(async () => transport.handler?.("connected"));
		await act(async () => {
			handlerFor("tool_approval_state")({
				sessionId: "s-1",
				items: [{ requestId: "live1", sessionId: "s-1", toolName: "edit_file" }],
			});
		});
		expect(current.pendingToolApprovals).toHaveLength(1);
		await act(async () => {
			release();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(current.pendingToolApprovals).toHaveLength(1);
	});
});
