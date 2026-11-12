// @vitest-environment jsdom
//
// Wave 13, item 21: the fork button sits on one message but copies the whole
// chat so far. Its tooltip must say that, not suggest it branches from here.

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

describe("fork button wording (wave 13, item 21)", () => {
	it("says it copies the whole chat so far, not a branch from this message", async () => {
		await act(async () => {
			root.render(
				<ChatMessages
					chatTransportState="connected"
					error={null}
					messages={[
						{ id: "u", sessionId: "s", role: "user", content: "hi", createdAt: 1 },
						{ id: "a", sessionId: "s", role: "assistant", content: "hello", createdAt: 2 },
					]}
					onAnswerAskQuestion={vi.fn()}
					onApproveToolApproval={vi.fn()}
					onForkSession={vi.fn()}
					onRejectToolApproval={vi.fn()}
					pendingAskQuestions={[]}
					pendingToolApprovals={[]}
					sessionId="s"
					status="completed"
				/>,
			);
		});
		const button = [...container.querySelectorAll("button")].find(
			(b) => b.getAttribute("aria-label") === "Copy to a new chat",
		);
		expect(button).toBeDefined();
		const tip = `${button?.getAttribute("title") ?? ""} ${button?.textContent ?? ""}`;
		expect(tip).toContain("whole chat");
		expect(tip).not.toMatch(/from here/i);
	});
});

describe("answering a question that fails (wave 13, item 21)", () => {
	it("shows the error inline and keeps the question and its options", async () => {
		const onAnswer = vi.fn(async () => {
			throw new Error("Your answer was not sent. Check the connection and try again.");
		});
		await act(async () => {
			root.render(
				<ChatMessages
					chatTransportState="connected"
					error={null}
					messages={[{ id: "u", sessionId: "s", role: "user", content: "hi", createdAt: 1 }]}
					onAnswerAskQuestion={onAnswer}
					onApproveToolApproval={vi.fn()}
					onRejectToolApproval={vi.fn()}
					pendingAskQuestions={[
						{
							requestId: "q1",
							sessionId: "s",
							createdAt: new Date().toISOString(),
							question: "Which one?",
							options: ["Apples", "Pears"],
						},
					]}
					pendingToolApprovals={[]}
					sessionId="s"
					status="running"
				/>,
			);
		});
		const option = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Apples"));
		expect(option).toBeDefined();
		await act(async () => option?.click());
		for (let i = 0; i < 4; i += 1) await act(async () => Promise.resolve());
		expect(onAnswer).toHaveBeenCalledWith("q1", "Apples");
		expect(container.textContent).toContain("Your answer was not sent");
		expect(container.textContent).toContain("Which one?");
		expect(container.textContent).toContain("Pears");
	});
});

