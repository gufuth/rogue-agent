// @vitest-environment jsdom
//
// 1.0.1: the live run is calm. Only the newest steps show; older ones fold
// under "N earlier steps". Problems never fold. When the run ends the same
// block turns into the finished "Worked for" row without being rebuilt.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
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

const user: ChatMessage = { id: "u", sessionId: "s", role: "user", content: "go", createdAt: 1 };
const read = (n: number, isError = false): ChatMessage => ({
	id: `t${n}`,
	sessionId: "s",
	role: "tool",
	createdAt: 10 + n,
	content: JSON.stringify({
		toolName: "read_files",
		input: { files: [{ path: `file${n}.ts` }] },
		result: isError ? { error: "no such file" } : [{ query: `file${n}.ts`, result: "ok", success: true }],
		isError,
	}),
});

/** Text a person can see: skips anything inside a hidden (closed) section. */
function visibleText(): string {
	const out: string[] = [];
	const walk = (node: Node) => {
		if (node.nodeType === Node.TEXT_NODE) {
			out.push(node.textContent ?? "");
			return;
		}
		if (node instanceof HTMLElement && (node.hidden || node.hasAttribute("hidden"))) return;
		for (const child of node.childNodes) walk(child);
	};
	walk(container);
	return out.join(" ");
}

async function show(messages: ChatMessage[], status: "running" | "completed") {
	await act(async () => {
		root.render(
			<ChatMessages
				chatTransportState="connected"
				error={null}
				messages={messages}
				onAnswerAskQuestion={vi.fn()}
				onApproveToolApproval={vi.fn()}
				onRejectToolApproval={vi.fn()}
				pendingAskQuestions={[]}
				pendingToolApprovals={[]}
				sessionId="s"
				status={status}
			/>,
		);
	});
}

const earlierButton = () =>
	[...container.querySelectorAll("button")].find((b) => /earlier steps?/.test(b.textContent ?? ""));

describe("1.0.1: a live run shows only its newest steps", () => {
	it("folds older steps under '4 earlier steps' and shows the last 3", async () => {
		await show([user, ...[1, 2, 3, 4, 5, 6, 7].map((n) => read(n))], "running");
		expect(earlierButton()?.textContent).toContain("4 earlier steps");
		const text = visibleText();
		for (const n of [5, 6, 7]) expect(text).toContain(`file${n}.ts`);
		for (const n of [1, 2, 3, 4]) expect(text).not.toContain(`file${n}.ts`);
	});

	it("opens the fold on a click and shows the older steps", async () => {
		await show([user, ...[1, 2, 3, 4, 5, 6, 7].map((n) => read(n))], "running");
		await act(async () => earlierButton()?.click());
		expect(visibleText()).toContain("file1.ts");
	});

	it("keeps an early failure visible outside the fold", async () => {
		await show([user, read(1, true), ...[2, 3, 4, 5, 6, 7].map((n) => read(n))], "running");
		expect(visibleText()).toContain("file1.ts");
	});

	it("does not fold a short run", async () => {
		await show([user, read(1), read(2)], "running");
		expect(earlierButton()).toBeUndefined();
		expect(visibleText()).toContain("file1.ts");
	});

	it("turns into the finished block without rebuilding it", async () => {
		const steps = [1, 2, 3, 4, 5, 6, 7].map((n) => read(n));
		await show([user, ...steps], "running");
		const before = earlierButton();
		expect(before).toBeDefined();
		const answer: ChatMessage = { id: "a", sessionId: "s", role: "assistant", content: "All done.", createdAt: 99 };
		await show([user, ...steps, answer], "completed");
		const finished = [...container.querySelectorAll("button")].find((b) => /Worked/.test(b.textContent ?? ""));
		expect(finished).toBeDefined();
		expect(finished).toBe(before);
		expect(visibleText()).toContain("All done.");
	});
});
