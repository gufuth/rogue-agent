// @vitest-environment jsdom
//
// Wave 10, item 6: a reply for an earlier turn must not write into a newer one.
// The send response used to put reasoning, images and token figures onto
// whichever assistant bubble was current when it arrived.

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
});

describe("wave 10, item 6: a late reply does not write into the next turn", () => {
	it("an earlier turn's reasoning, image and token figures stay out of the newer turn", async () => {
		const firstReply = deferred<unknown>();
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
					const request = args?.request as
						| { action?: string; config?: { sessionId?: string } }
						| undefined;
					if (request?.action === "start") {
						return { sessionId: request.config?.sessionId };
					}
					if (request?.action === "send") return await firstReply.promise;
					return { ok: true, promptsInQueue: [] };
				}
				return [];
			},
		);
		let send!: Promise<boolean>;
		await act(async () => {
			send = current.sendPrompt("first");
			for (let i = 0; i < 8; i += 1) await Promise.resolve();
		});
		const sessionId = current.sessionId;
		expect(sessionId).toBeTruthy();
		// The runtime moves on to the next queued prompt before the first reply lands.
		await act(async () => {
			handlerFor("chat_event")({
				sessionId,
				stream: "chat_queued_prompt_start",
				chunk: JSON.stringify({
					promptId: "p2",
					prompt: "second",
					attachmentCount: 0,
				}),
				ts: Date.now(),
				index: 1,
			});
		});
		await act(async () => {
			firstReply.resolve({
				ok: true,
				result: {
					text: "",
					finishReason: "stop",
					usage: { inputTokens: 111, outputTokens: 22 },
					messages: [
						{
							role: "assistant",
							content: [
								{ type: "thinking", thinking: "OLD REASONING" },
								{ type: "image", data: "b2xkLWltYWdl", mediaType: "image/png" },
							],
						},
					],
				},
			});
			await send;
		});
		const serialized = JSON.stringify(current.messages);
		expect(serialized).not.toContain("OLD REASONING");
		expect(serialized).not.toContain("b2xkLWltYWdl");
		expect(current.messages.some((m) => m.meta?.inputTokens === 111)).toBe(
			false,
		);
		expect((current as Record<string, unknown>).tokensIn).not.toBe(111);
	});
});
