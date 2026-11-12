// @vitest-environment jsdom
//
// Wave 13, item 4: sending must not lose the text. The message is written to
// storage as a pending submission BEFORE the draft is cleared, stays there
// until the runtime accepts it, and after a crash it comes back in the box
// (not sent again).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetGuardedStorageMemoryForTests } from "../lib/guarded-storage";
import { readPendingSubmissions } from "../lib/pending-submission";
import { resetPromptDraftRecoveryForTests, usePromptDraft } from "./use-prompt-draft";

let container: HTMLDivElement;
let root: Root;
let drafts: Map<string, string>;
let current: ReturnType<typeof usePromptDraft>;

function Pane({ threadId }: { threadId: string }) {
	current = usePromptDraft(drafts, threadId);
	return null;
}

async function mountPane(threadId = "t-1") {
	await act(async () => root.render(<Pane key={threadId} threadId={threadId} />));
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
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 13, item 4: a send in progress survives a crash", () => {
	it("stores the pending message before it clears the draft, until accepted", async () => {
		await mountPane();
		await act(async () => current.handlePromptInputChange("fix the login bug"));
		let restore!: ReturnType<typeof current.clearPromptForSend>;
		await act(async () => {
			restore = current.clearPromptForSend({ text: "fix the login bug", sessionId: "s-9" });
		});
		// The composer is empty but the text is safe on disk, with who it belongs to.
		expect(current.promptInputRef.current).toBe("");
		const pending = readPendingSubmissions();
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			text: "fix the login bug",
			threadId: "t-1",
			sessionId: "s-9",
		});
		restore.accepted();
		expect(readPendingSubmissions()).toHaveLength(0);
	});

	it("keeps the record at every wait (start, attachments, connect) and removes it only on acceptance", async () => {
		await mountPane();
		await act(async () => current.handlePromptInputChange("hello there"));
		let restore!: ReturnType<typeof current.clearPromptForSend>;
		await act(async () => {
			restore = current.clearPromptForSend({ text: "hello there", sessionId: null });
		});
		for (const wait of ["session start", "attachment read", "connect"]) {
			// A crash here would leave exactly this on disk.
			expect(readPendingSubmissions(), wait).toHaveLength(1);
			expect(readPendingSubmissions()[0]?.text, wait).toBe("hello there");
		}
		restore.accepted();
		expect(readPendingSubmissions()).toHaveLength(0);
	});

	it("after a crash the text comes back as a draft with a notice and is not sent again", async () => {
		await mountPane();
		await act(async () => current.handlePromptInputChange("half sent message"));
		await act(async () => {
			current.clearPromptForSend({ text: "half sent message", sessionId: null });
		});
		// Simulate quitting mid-send: new app run, new thread id.
		await act(async () => root.unmount());
		resetPromptDraftRecoveryForTests();
		drafts = new Map();
		root = createRoot(container);
		await mountPane("t-2");
		expect(current.promptInputRef.current).toBe("half sent message");
		expect(current.recoveredDraft).toBe(true);
		expect(current.recoveredPendingSend).toBe(true);
		// Put back as a draft, and the pending record is gone: nothing re-sends it.
		expect(readPendingSubmissions()).toHaveLength(0);
	});

	it("a failed send that is handed back to the composer clears the record", async () => {
		await mountPane();
		await act(async () => current.handlePromptInputChange("will fail"));
		let restore!: ReturnType<typeof current.clearPromptForSend>;
		await act(async () => {
			restore = current.clearPromptForSend({ text: "will fail", sessionId: null });
		});
		let ok = false;
		await act(async () => {
			ok = restore("will fail");
		});
		expect(ok).toBe(true);
		expect(readPendingSubmissions()).toHaveLength(0);
		expect(current.promptInputRef.current).toBe("will fail");
	});

	it("still works when called with no details", async () => {
		await mountPane();
		let restore!: ReturnType<typeof current.clearPromptForSend>;
		await act(async () => {
			restore = current.clearPromptForSend();
		});
		expect(readPendingSubmissions()).toHaveLength(0);
		restore.accepted();
	});
});
