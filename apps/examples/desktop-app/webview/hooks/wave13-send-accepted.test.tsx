// @vitest-environment jsdom
//
// Wave 13, item 4 (runtime side): sendPrompt tells the caller when the runtime
// has taken the prompt, and not before. Until then the caller keeps its saved
// copy of the message.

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
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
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

function mockRuntime(options: {
	start: Promise<{ sessionId: string; workspaceRoot?: string; cwd?: string }>;
	send: Promise<unknown>;
}) {
	invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
		if (command === "get_process_context") {
			return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
		}
		if (command === "chat_session_command") {
			const request = args?.request as { action?: string } | undefined;
			if (request?.action === "start") return await options.start;
			if (request?.action === "send") return await options.send;
			return { ok: true, promptsInQueue: [] };
		}
		return [];
	});
}

describe("wave 13, item 4: acceptance is reported only once the runtime has the prompt", () => {
	it("not while the session is starting or the send is in flight; yes when the reply is ok", async () => {
		const start = deferred<{ sessionId: string; workspaceRoot: string; cwd: string }>();
		const send = deferred<unknown>();
		mockRuntime({ start: start.promise, send: send.promise });
		const accepted = vi.fn();
		let result!: Promise<boolean>;
		await act(async () => {
			result = current.sendPrompt("hello", [], { onAccepted: accepted });
			for (let i = 0; i < 5; i += 1) await Promise.resolve();
		});
		expect(accepted).not.toHaveBeenCalled(); // waiting on the session to start
		await act(async () => {
			start.resolve({ sessionId: "s-acc", workspaceRoot: "/w", cwd: "/w" });
			for (let i = 0; i < 8; i += 1) await Promise.resolve();
		});
		expect(accepted).not.toHaveBeenCalled(); // send is posted but unanswered
		await act(async () => {
			send.resolve({
				ok: true,
				result: { text: "done", finishReason: "stop" },
				promptsInQueue: [],
			});
			await result;
		});
		expect(accepted).toHaveBeenCalledTimes(1);
	});

	it("is reported early when the runtime starts streaming for the session", async () => {
		const send = deferred<unknown>();
		mockRuntime({ start: Promise.resolve({ sessionId: "s-stream", workspaceRoot: "/w", cwd: "/w" }), send: send.promise });
		const accepted = vi.fn();
		let result!: Promise<boolean>;
		await act(async () => {
			result = current.sendPrompt("hello", [], { onAccepted: accepted });
			for (let i = 0; i < 12; i += 1) await Promise.resolve();
		});
		expect(accepted).not.toHaveBeenCalled();
		await act(async () => {
			handlerFor("chat_event")({
				sessionId: "s-stream",
				stream: "chat_text",
				chunk: "working on it",
			});
		});
		expect(accepted).toHaveBeenCalledTimes(1);
		await act(async () => {
			send.resolve({ ok: true, result: { text: "x", finishReason: "stop" }, promptsInQueue: [] });
			await result;
		});
		expect(accepted).toHaveBeenCalledTimes(1);
	});

	it("is not reported when the send fails", async () => {
		const send = deferred<unknown>();
		mockRuntime({ start: Promise.resolve({ sessionId: "s-fail", workspaceRoot: "/w", cwd: "/w" }), send: send.promise });
		const accepted = vi.fn();
		let result!: Promise<boolean>;
		await act(async () => {
			result = current.sendPrompt("hello", [], { onAccepted: accepted });
			for (let i = 0; i < 12; i += 1) await Promise.resolve();
		});
		await act(async () => {
			send.reject(new Error("connection lost"));
			await result;
		});
		expect(accepted).not.toHaveBeenCalled();
	});
});
