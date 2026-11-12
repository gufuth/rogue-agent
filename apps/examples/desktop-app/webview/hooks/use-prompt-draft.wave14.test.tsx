// @vitest-environment jsdom
//
// Wave 14, item 4: every unsent draft is durable, keyed by its thread. Sending
// or clearing thread B removes only B's entry, so a restart still finds A's.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetGuardedStorageMemoryForTests } from "../lib/guarded-storage";
import { resetPromptDraftRecoveryForTests, usePromptDraft } from "./use-prompt-draft";

let container: HTMLDivElement;
let root: Root;
let drafts: Map<string, string>;
let current: ReturnType<typeof usePromptDraft>;

function Pane({ threadId }: { threadId: string }) {
	current = usePromptDraft(drafts, threadId);
	return null;
}
async function mountPane(threadId: string) {
	await act(async () => root.render(<Pane key={threadId} threadId={threadId} />));
}
async function restart() {
	await act(async () => root.render(null));
	drafts = new Map();
	resetPromptDraftRecoveryForTests();
}

beforeEach(() => {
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
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 14, item 4: drafts are kept per thread", () => {
	it("draft in A, type in B, send B, restart: A is recovered", async () => {
		await mountPane("A");
		await act(async () => current.handlePromptInputChange("long prompt in A"));
		await mountPane("B");
		await act(async () => current.handlePromptInputChange("quick thing in B"));
		await act(async () => {
			current.clearPromptForSend({ text: "quick thing in B", sessionId: "s-b" }).accepted();
		});
		await restart();
		await mountPane("after-restart");
		expect(current.promptInputRef.current).toBe("long prompt in A");
		expect(current.recoveredDraft).toBe(true);
	});

	it("two unsent drafts are both recovered, one per new chat", async () => {
		await mountPane("A");
		await act(async () => current.handlePromptInputChange("draft A"));
		await mountPane("B");
		await act(async () => current.handlePromptInputChange("draft B"));
		await restart();
		await mountPane("n1");
		const first = current.promptInputRef.current;
		await mountPane("n2");
		const second = current.promptInputRef.current;
		expect([first, second].sort()).toEqual(["draft A", "draft B"]);
	});

	it("a recovered draft that is then erased is not recovered again", async () => {
		await mountPane("A");
		await act(async () => current.handlePromptInputChange("only A"));
		await restart();
		await mountPane("n1");
		await act(async () => current.handlePromptInputChange(""));
		await restart();
		await mountPane("n2");
		expect(current.promptInputRef.current).toBe("");
	});
});
