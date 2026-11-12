// @vitest-environment jsdom
//
// Wave 14, item 43: the fork button on an earlier answer copies the WHOLE chat, not the
// chat up to that answer. A safe cut at a message is not possible from the screen: the
// only cut the helper has (beforeRunCount) also rolls the project files back to a
// checkpoint, which a "copy to a new chat" button must never do. So the button keeps
// its plain note and calls the fork with no cut.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMessages } from "./chat-messages";

CSSStyleSheet.prototype.replaceSync ??= function replaceSync() {} as never;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	window.localStorage.setItem("ra.chatLevel", "everything");
	HTMLElement.prototype.scrollTo = vi.fn();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 14, item 43: fork from an earlier answer", () => {
	it("says it does not stop at this message and calls the fork with no cut", async () => {
		const onFork = vi.fn();
		await act(async () => {
			root.render(
				<ChatMessages
					chatTransportState="connected"
					error={null}
					messages={[
						{ id: "u1", sessionId: "s", role: "user", content: "first", createdAt: 1 },
						{ id: "a1", sessionId: "s", role: "assistant", content: "answer one", createdAt: 2 },
						{ id: "u2", sessionId: "s", role: "user", content: "second", createdAt: 3 },
						{ id: "a2", sessionId: "s", role: "assistant", content: "answer two", createdAt: 4 },
					]}
					onAnswerAskQuestion={vi.fn()}
					onApproveToolApproval={vi.fn()}
					onForkSession={onFork}
					onRejectToolApproval={vi.fn()}
					pendingAskQuestions={[]}
					pendingToolApprovals={[]}
					sessionId="s"
					status="completed"
				/>,
			);
		});
		const buttons = [...container.querySelectorAll("button")].filter(
			(b) => b.getAttribute("aria-label") === "Copy to a new chat",
		);
		expect(buttons.length).toBeGreaterThan(0);
		for (const b of buttons) expect(b.getAttribute("title")).toContain("does not stop at this message");
		await act(async () => buttons[0]?.click());
		expect(onFork).toHaveBeenCalledTimes(1);
		expect(onFork.mock.calls[0]).toHaveLength(0);
	});
});
