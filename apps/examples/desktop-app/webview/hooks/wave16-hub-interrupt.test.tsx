// @vitest-environment jsdom
//
// Wave 16, f15: when the helper (Hub) restarts during a send, the chat says
// "Send your message again", so the typed text must be back in the box as a
// draft (never sent by itself) and its saved copy must still be there.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetGuardedStorageMemoryForTests } from "../lib/guarded-storage";
import { readPendingSubmissions } from "../lib/pending-submission";
import { useChatSession } from "./use-chat-session";
import { resetPromptDraftRecoveryForTests, usePromptDraft } from "./use-prompt-draft";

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
		subscribeTransportState: vi.fn((handler: (state: string) => void) => {
			handler("connected");
			return () => undefined;
		}),
	},
}));

let container: HTMLDivElement;
let root: Root;
let chat: ReturnType<typeof useChatSession>;
let draft: ReturnType<typeof usePromptDraft>;
let drafts: Map<string, string>;

function Harness() {
	chat = useChatSession("local");
	draft = usePromptDraft(drafts, "t-1");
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
	resetGuardedStorageMemoryForTests();
	resetPromptDraftRecoveryForTests();
	drafts = new Map();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	invokeMock.mockReset();
	invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
		if (command === "get_process_context") {
			return { environmentId: "local", cwd: "/w", workspaceRoot: "/w" };
		}
		if (command === "chat_session_command") {
			const request = args?.request as { action?: string } | undefined;
			if (request?.action === "start") return { sessionId: "s-1", workspaceRoot: "/w", cwd: "/w" };
			if (request?.action === "send") {
				return {
					result: {
						finishReason: "aborted",
						hubInterrupted: true,
						text: "Interrupted: Cline Hub restarted. Send your message again to continue.",
					},
				};
			}
			return { ok: true, promptsInQueue: [] };
		}
		return [];
	});
	await act(async () => root.render(<Harness />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

describe("wave 16, f15: text survives a Hub restart during a send", () => {
	it("tells the caller the send was interrupted by a Hub restart", async () => {
		const onHubInterrupted = vi.fn();
		await act(async () => {
			await chat.sendPrompt("fix the login bug", [], { onHubInterrupted });
		});
		expect(onHubInterrupted).toHaveBeenCalledTimes(1);
	});

	it("puts the text back in the box as a draft and keeps the saved copy", async () => {
		await act(async () => draft.handlePromptInputChange("fix the login bug"));
		let sent!: ReturnType<typeof draft.clearPromptForSend>;
		await act(async () => {
			sent = draft.clearPromptForSend({ text: "fix the login bug", sessionId: "s-1" });
		});
		expect(draft.promptInputRef.current).toBe("");
		let ok = false;
		await act(async () => {
			ok = sent.restoreKeepingCopy("fix the login bug");
		});
		expect(ok).toBe(true);
		expect(draft.promptInputRef.current).toBe("fix the login bug");
		const kept = readPendingSubmissions();
		expect(kept).toHaveLength(1);
		expect(kept[0]?.text).toBe("fix the login bug");
	});
});
