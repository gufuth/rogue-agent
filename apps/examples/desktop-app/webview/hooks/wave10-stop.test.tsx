// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatSession } from "./use-chat-session";

const { invokeMock, subscribeMock } = vi.hoisted(() => ({
	invokeMock: vi.fn(),
	subscribeMock: vi.fn(
		(_eventName: string, _handler: (payload: unknown) => void) => () =>
			undefined,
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
	const promise = new Promise<T>((next) => {
		resolve = next;
	});
	return { promise, resolve };
}

function handlerFor(eventName: string): (payload: unknown) => void {
	const handler = subscribeMock.mock.calls.find(
		([subscribedEvent]) => subscribedEvent === eventName,
	)?.[1];
	expect(handler).toBeDefined();
	return handler as (payload: unknown) => void;
}

function actions(): string[] {
	return invokeMock.mock.calls
		.filter(([command]) => command === "chat_session_command")
		.map(([, args]) => (args as { request?: { action?: string } })?.request?.action ?? "");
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
	invokeMock.mockImplementation(async (command: string) => {
		if (command === "get_process_context") {
			return {
				environmentId: "local",
				cwd: "/workspace/cline",
				workspaceRoot: "/workspace/cline",
			};
		}
		return [];
	});
	await act(async () => root.render(<HookHarness />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("wave 10, item 1: Stop works while a task is still starting", () => {
	it("a Stop pressed during the first start sends nothing and shuts the new session down", async () => {
		const startResponse = deferred<{ sessionId: string }>();
		invokeMock.mockImplementation(
			async (command: string, args?: Record<string, unknown>) => {
				if (command === "get_process_context") {
					return {
						environmentId: "local",
						cwd: "/workspace/cline",
						workspaceRoot: "/workspace/cline",
					};
				}
				if (command === "chat_session_command") {
					const request = args?.request as { action?: string } | undefined;
					if (request?.action === "start") return await startResponse.promise;
					return { ok: true, promptsInQueue: [] };
				}
				return [];
			},
		);
		let send!: Promise<boolean>;
		await act(async () => {
			send = current.sendPrompt("Do the thing");
			for (let i = 0; i < 5; i += 1) await Promise.resolve();
		});
		expect(actions()).toContain("start");
		await act(async () => {
			await current.abort();
		});
		await act(async () => {
			startResponse.resolve({ sessionId: "session-stopped-while-starting" });
			expect(await send).toBe(false);
		});
		expect(actions()).not.toContain("send");
		expect(actions()).toContain("abort");
		expect(["starting", "running", "stopping"]).not.toContain(current.status);
	});
});

describe("wave 10, item 2: Stop says only what is true", () => {
	async function runningSession(abortResponse: () => Promise<unknown>) {
		invokeMock.mockImplementation(
			async (command: string, args?: Record<string, unknown>) => {
				if (command === "chat_session_command") {
					const request = args?.request as { action?: string } | undefined;
					if (request?.action === "start") return { sessionId: "s-stop" };
					if (request?.action === "abort") return await abortResponse();
				}
				return [];
			},
		);
		await act(async () => current.start(current.config));
		await act(async () => {
			handlerFor("chat_session_status")({ sessionId: "s-stop", status: "running" });
		});
		expect(current.status).toBe("running");
	}

	it("never shows cancelled from a timer alone; says the stop is not confirmed", async () => {
		vi.useFakeTimers();
		await runningSession(() => new Promise(() => {}));
		await act(async () => {
			void current.abort();
			await Promise.resolve();
		});
		expect(current.status).toBe("stopping");
		await act(async () => {
			await vi.advanceTimersByTimeAsync(5000);
		});
		expect(current.status).not.toBe("cancelled");
		expect(current.status).not.toBe("stopping");
		expect(current.error ?? "").toMatch(/stop not confirmed/i);
	});

	it("shows a plain message when the stop request fails", async () => {
		await runningSession(() => Promise.reject(new Error("socket closed")));
		await act(async () => {
			await current.abort();
		});
		expect(current.status).toBe("running");
		expect(current.error ?? "").toMatch(/could not stop/i);
		expect(current.error ?? "").not.toMatch(/socket/i);
	});
});
