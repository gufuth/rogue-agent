// @vitest-environment jsdom
//
// Wave 15, item 1: after the connection drops during a local run, the outcome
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

async function dropWith(options: { onAccepted: () => void; onOutcomeUnknown: () => void }) {
	await act(async () => {
		await current.sendPrompt("edit the files", [], options);
	});
}

async function reconnect() {
	await act(async () => transport.handler?.("reconnecting"));
	await act(async () => transport.handler?.("connected"));
	await act(async () => {
		for (let i = 0; i < 10; i += 1) await Promise.resolve();
	});
}

describe("wave 17, B3: an empty-text send is never proven by any transcript", () => {
	it("keeps the saved copy of an attachment-only send even when the transcript has user messages", async () => {
		const onAccepted = vi.fn();
		const onOutcomeUnknown = vi.fn();
		await act(async () => {
			await current.sendPrompt(
				"   ",
				[new File([new Uint8Array([137, 80, 78, 71])], "pic.png", { type: "image/png" })],
				{ onAccepted, onOutcomeUnknown },
			);
		});
		// The path under test really was reached: the outcome is unknown.
		expect(onOutcomeUnknown).toHaveBeenCalledTimes(1);
		helperStatus = "completed";
		helperMessages = [
			{ id: "u-old", sessionId: "s-1", role: "user", content: "an older message", createdAt: 1 },
			{ id: "a-h", sessionId: "s-1", role: "assistant", content: "Done.", createdAt: 2 },
		];
		await reconnect();
		expect(onAccepted).not.toHaveBeenCalled();
	});
});

describe("wave 15, item 1: an unknown send is not an accepted send", () => {
	it("does not call onAccepted when the connection drops before the helper answers, and says the outcome is unknown", async () => {
		const onAccepted = vi.fn();
		const onOutcomeUnknown = vi.fn();
		await dropWith({ onAccepted, onOutcomeUnknown });
		expect(onOutcomeUnknown).toHaveBeenCalledTimes(1);
		expect(onAccepted).not.toHaveBeenCalled();
	});

	it("keeps the saved copy while the helper's transcript does not hold the prompt", async () => {
		const onAccepted = vi.fn();
		await dropWith({ onAccepted, onOutcomeUnknown: vi.fn() });
		helperStatus = "completed";
		helperMessages = [
			{ id: "a-h", sessionId: "s-1", role: "assistant", content: "Hello", createdAt: 2 },
		];
		await reconnect();
		expect(onAccepted).not.toHaveBeenCalled();
	});

	it("releases the saved copy once the helper's transcript proves the prompt arrived", async () => {
		const onAccepted = vi.fn();
		await dropWith({ onAccepted, onOutcomeUnknown: vi.fn() });
		helperStatus = "completed";
		helperMessages = [
			{ id: "u-h", sessionId: "s-1", role: "user", content: "edit the files", createdAt: 1 },
			{ id: "a-h", sessionId: "s-1", role: "assistant", content: "Done.", createdAt: 2 },
		];
		await reconnect();
		expect(onAccepted).toHaveBeenCalledTimes(1);
	});
});

describe("wave 18, B3: only a message newer than the send counts as proof", () => {
	async function twoSendsSecondDropped() {
		// First "fix tests" went through and is in the helper's transcript.
		sendShouldDrop = false;
		await act(async () => {
			await current.sendPrompt("fix tests", [], {});
		});
		// The second "fix tests" is lost to an outage.
		sendShouldDrop = true;
		const onAccepted = vi.fn();
		const onOutcomeUnknown = vi.fn();
		await act(async () => {
			await current.sendPrompt("fix tests", [], { onAccepted, onOutcomeUnknown });
		});
		expect(onOutcomeUnknown).toHaveBeenCalledTimes(1);
		helperStatus = "completed";
		return onAccepted;
	}
	const oldMessage = { id: "u-old", sessionId: "s-1", role: "user", content: "fix tests", createdAt: 1 };
	const answer = { id: "a-h", sessionId: "s-1", role: "assistant", content: "Done.", createdAt: 2 };

	it("an older message with the same words does not release the saved copy of a dropped send", async () => {
		const onAccepted = await twoSendsSecondDropped();
		helperMessages = [oldMessage, answer];
		await reconnect();
		expect(onAccepted).not.toHaveBeenCalled();
	});

	it("a newer message with the same words does", async () => {
		const onAccepted = await twoSendsSecondDropped();
		helperMessages = [
			oldMessage,
			answer,
			{ id: "u-new", sessionId: "s-1", role: "user", content: "fix tests", createdAt: 3 },
		];
		await reconnect();
		expect(onAccepted).toHaveBeenCalledTimes(1);
	});
});
