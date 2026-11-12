// @vitest-environment jsdom
//
// Wave 19, f22: when the waiting-sends list is full (20), sending must not
// clear the box. The save is refused, so the typed text would have no copy
// anywhere. An attachment-only send (no text) still clears as before.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetGuardedStorageMemoryForTests } from "../lib/guarded-storage";
import {
	PENDING_SUBMISSION_LIMIT,
	readPendingSubmissions,
	savePendingSubmission,
} from "../lib/pending-submission";
import { resetPromptDraftRecoveryForTests, usePromptDraft } from "./use-prompt-draft";

let container: HTMLDivElement;
let root: Root;
let drafts: Map<string, string>;
let current: ReturnType<typeof usePromptDraft>;

function Pane({ threadId }: { threadId: string }) {
	current = usePromptDraft(drafts, threadId);
	return null;
}

function fillQueue() {
	for (let i = 0; i < PENDING_SUBMISSION_LIMIT; i++) {
		savePendingSubmission({ threadId: "other", text: `waiting ${i}` });
	}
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
	await act(async () => root.render(<Pane threadId="t-1" />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 19, f22: a full waiting list keeps the typed text", () => {
	it("does not clear the box when the saved copy is refused", async () => {
		fillQueue();
		await act(async () => current.setPromptInput("important words"));
		let result!: ReturnType<typeof current.clearPromptForSend>;
		await act(async () => {
			result = current.clearPromptForSend({ text: "important words", sessionId: null });
		});
		expect(result.refused).toBe(true);
		expect(current.promptInputRef.current).toBe("important words");
		expect(drafts.get("t-1")).toBe("important words");
		expect(readPendingSubmissions()).toHaveLength(PENDING_SUBMISSION_LIMIT);
	});

	it("still clears the box when the copy was saved", async () => {
		await act(async () => current.setPromptInput("normal send"));
		let result!: ReturnType<typeof current.clearPromptForSend>;
		await act(async () => {
			result = current.clearPromptForSend({ text: "normal send", sessionId: null });
		});
		expect(result.refused).toBe(false);
		expect(current.promptInputRef.current).toBe("");
	});

	it("still clears for an attachment-only send, even with a full list", async () => {
		fillQueue();
		await act(async () => current.setPromptInput("   "));
		let result!: ReturnType<typeof current.clearPromptForSend>;
		await act(async () => {
			result = current.clearPromptForSend({ text: "", sessionId: null, attachmentCount: 2 });
		});
		expect(result.refused).toBe(false);
		expect(current.promptInputRef.current).toBe("");
	});
});
