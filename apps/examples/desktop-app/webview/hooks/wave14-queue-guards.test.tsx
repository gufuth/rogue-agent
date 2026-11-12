// @vitest-environment jsdom
//
// Wave 14, item 18: queue replies are applied only if the session, the turn
// and the queue revision are still the ones the request was made for.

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
	for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const item = (id: string) => ({ id, prompt: id, createdAt: 1 });

let queueReplies: Array<ReturnType<typeof deferred<unknown>>>;
let actionReply: ReturnType<typeof deferred<unknown>> | null;

beforeEach(async () => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	if (typeof window.localStorage.clear !== "function") {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: window.sessionStorage,
		});
	}
	window.localStorage.clear();
	queueReplies = [];
	actionReply = null;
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
			if (request?.action === "start") return { sessionId: "s-1", workspaceRoot: "/w", cwd: "/w" };
			if (request?.action === "pending_prompts") {
				const d = deferred<unknown>();
				queueReplies.push(d);
				return await d.promise;
			}
			if (request?.action === "update_pending_prompt" && actionReply) {
				return await actionReply.promise;
			}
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

describe("wave 14, item 18: queue replies are guarded", () => {
	it("a queue read that returns after the chat was reset is not shown", async () => {
		await act(async () => {
			await current.start(current.config);
			await flush();
		});
		expect(queueReplies.length).toBeGreaterThan(0);
		await act(async () => {
			await current.reset();
		});
		await act(async () => {
			for (const d of queueReplies) d.resolve({ ok: true, promptsInQueue: [item("stale")] });
			await flush();
		});
		expect(current.promptsInQueue).toEqual([]);
	});

	it("an edit reply that arrives after a newer queue snapshot does not overwrite it", async () => {
		await act(async () => {
			await current.start(current.config);
			await flush();
		});
		for (const d of queueReplies) d.resolve({ ok: true, promptsInQueue: [] });
		await act(async () => {
			await flush();
		});
		actionReply = deferred<unknown>();
		let editing!: Promise<void>;
		await act(async () => {
			editing = current.updatePromptInQueue("p1", "changed");
			await flush();
		});
		await act(async () => {
			handlerFor("prompts_in_queue_state")({ sessionId: "s-1", items: [item("newer")] });
		});
		expect(current.promptsInQueue.map((p) => p.id)).toEqual(["newer"]);
		await act(async () => {
			actionReply?.resolve({ ok: true, promptsInQueue: [item("older")] });
			await editing;
		});
		expect(current.promptsInQueue.map((p) => p.id)).toEqual(["newer"]);
	});
});
