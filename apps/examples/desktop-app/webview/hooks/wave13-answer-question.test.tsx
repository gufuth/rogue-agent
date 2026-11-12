// @vitest-environment jsdom
//
// Wave 13, item 21: if sending an answer to the agent's question fails, the
// question stays on screen and the caller gets a plain error to show, so the
// person can send it again. It used to be a silent unhandled rejection.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatSession } from "./use-chat-session";

const { invokeMock, subscribeMock } = vi.hoisted(() => ({
	invokeMock: vi.fn(),
	subscribeMock: vi.fn(
		(_eventName: string, _handler: (payload: unknown) => void) => () => undefined,
	),
}));

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: {
		getTransportError: vi.fn(() => null),
		getTransportState: vi.fn(() => "connected"),
		invoke: invokeMock,
		subscribe: subscribeMock,
		subscribeTransportState: vi.fn(() => () => undefined),
	},
}));

let container: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useChatSession>;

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
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	invokeMock.mockReset();
	subscribeMock.mockClear();
	invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
		if (command === "respond_ask_question") throw new Error("RPC 500 internal");
		if (command === "get_process_context") {
			return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
		}
		if (command === "chat_session_command") {
			const request = args?.request as { action?: string } | undefined;
			if (request?.action === "start") {
				return { sessionId: "s1", workspaceRoot: "/w", cwd: "/w" };
			}
			if (request?.action === "send") return await new Promise(() => undefined);
			return { ok: true, promptsInQueue: [] };
		}
		return [];
	});
	await act(async () => root.render(<HookHarness />));
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

describe("wave 13, item 21: answering a question can fail visibly", () => {
	it("rejects with a plain message and keeps the question so the answer can be sent again", async () => {
		// Make s1 the active session; its send never finishes.
		await act(async () => {
			void current.sendPrompt("hello", []);
			for (let i = 0; i < 12; i += 1) await Promise.resolve();
		});
		// Put a question in through the live event the hook already listens to.
		const ask = subscribeMock.mock.calls.find(([name]) => name === "ask_question_requested")?.[1];
		expect(ask).toBeDefined();
		await act(async () => {
			ask?.({
				requestId: "q1",
				sessionId: "s1",
				createdAt: new Date().toISOString(),
				question: "Which one?",
				options: ["a", "b"],
			});
		});
		expect(current.pendingAskQuestions.map((q) => q.requestId)).toEqual(["q1"]);
		let message = "";
		await act(async () => {
			try {
				await current.answerAskQuestion("q1", "a");
			} catch (error) {
				message = error instanceof Error ? error.message : String(error);
			}
		});
		expect(message).toContain("answer was not sent");
		expect(message).not.toContain("RPC 500");
		expect(current.pendingAskQuestions.map((q) => q.requestId)).toEqual(["q1"]);
	});
});
