// @vitest-environment jsdom
//
// Wave 13, item 22 (reset part): "New chat" while a send is still preparing
// must cancel that send. It may not start a session, dispatch the prompt or
// write anything back into the cleared chat.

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
	const promise = new Promise<T>((next) => {
		resolve = next;
	});
	return { promise, resolve };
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
	await act(async () => root.render(<HookHarness />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

describe("wave 13, item 22: reset cancels a send that is still preparing", () => {
	it("a reset during session start sends nothing and leaves the cleared chat alone", async () => {
		const startResponse = deferred<{ sessionId: string }>();
		invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
			if (command === "get_process_context") {
				return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
			}
			if (command === "chat_session_command") {
				const request = args?.request as { action?: string } | undefined;
				if (request?.action === "start") return await startResponse.promise;
				return { ok: true, promptsInQueue: [] };
			}
			return [];
		});
		let send!: Promise<boolean>;
		await act(async () => {
			send = current.sendPrompt("Do the thing");
			for (let i = 0; i < 5; i += 1) await Promise.resolve();
		});
		expect(actions()).toContain("start");
		await act(async () => {
			await current.reset();
		});
		await act(async () => {
			startResponse.resolve({ sessionId: "orphan-session" });
			expect(await send).toBe(false);
		});
		expect(actions()).not.toContain("send");
		expect(actions()).toContain("abort");
		expect(current.sessionId).toBeNull();
		expect(current.status).toBe("idle");
		expect(current.messages).toHaveLength(0);
	});

	it("a reset while attachments are being read sends nothing", async () => {
		const reading = deferred<void>();
		const slowFile = {
			name: "a.txt",
			type: "text/plain",
			size: 3,
			arrayBuffer: async () => {
				await reading.promise;
				return new TextEncoder().encode("abc").buffer;
			},
			text: async () => {
				await reading.promise;
				return "abc";
			},
		} as unknown as File;
		invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
			if (command === "get_process_context") {
				return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
			}
			if (command === "chat_session_command") {
				const request = args?.request as { action?: string } | undefined;
				if (request?.action === "start") return { sessionId: "s-att" };
				return { ok: true, promptsInQueue: [] };
			}
			return [];
		});
		let send!: Promise<boolean>;
		await act(async () => {
			send = current.sendPrompt("with file", [slowFile]);
			for (let i = 0; i < 8; i += 1) await Promise.resolve();
		});
		await act(async () => {
			await current.reset();
		});
		await act(async () => {
			reading.resolve();
			await send;
		});
		expect(actions()).not.toContain("send");
		expect(current.sessionId).toBeNull();
		expect(current.messages).toHaveLength(0);
	});
});
