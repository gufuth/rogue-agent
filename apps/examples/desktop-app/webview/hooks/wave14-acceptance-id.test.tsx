// @vitest-environment jsdom
//
// Wave 14, item 17: a queued follow-up counts as accepted only on its own
// acknowledgement or its own queued-start event, never because an older turn
// is still emitting events.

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
function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}
function handlerFor(eventName: string): (payload: unknown) => void {
	const handler = subscribeMock.mock.calls.find(([name]) => name === eventName)?.[1];
	expect(handler).toBeDefined();
	return handler as (payload: unknown) => void;
}
const flush = async () => {
	for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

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
	await act(async () => root.render(<HookHarness />));
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

describe("wave 14, item 17: acceptance is tied to the submission", () => {
	it("an older turn's events do not accept a queued follow-up; its own queued-start does", async () => {
		const sends: Array<ReturnType<typeof deferred<unknown>>> = [];
		invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
			if (command === "get_process_context") {
				return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
			}
			if (command === "chat_session_command") {
				const request = args?.request as { action?: string } | undefined;
				if (request?.action === "start") {
					return { sessionId: "s-q", workspaceRoot: "/w", cwd: "/w" };
				}
				if (request?.action === "send") {
					const d = deferred<unknown>();
					sends.push(d);
					return await d.promise;
				}
				return { ok: true, promptsInQueue: [] };
			}
			return [];
		});
		const firstAccepted = vi.fn();
		const secondAccepted = vi.fn();
		await act(async () => {
			void current.sendPrompt("first task", [], { onAccepted: firstAccepted });
			await flush();
		});
		await act(async () => {
			void current.sendPrompt("second task", [], { onAccepted: secondAccepted });
			await flush();
		});
		// The first turn is running and streaming.
		await act(async () => {
			handlerFor("chat_event")({ sessionId: "s-q", stream: "chat_text", chunk: "working" });
		});
		expect(firstAccepted).toHaveBeenCalledTimes(1);
		expect(secondAccepted).not.toHaveBeenCalled();
		// The runtime starts the second prompt from its queue.
		await act(async () => {
			handlerFor("chat_event")({
				sessionId: "s-q",
				stream: "chat_queued_prompt_start",
				chunk: JSON.stringify({ promptId: "p2", prompt: "second task" }),
			});
		});
		expect(secondAccepted).toHaveBeenCalledTimes(1);
	});
});
