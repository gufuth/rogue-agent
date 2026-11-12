// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { ToolMessageBlock } from "./tool-message-block";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	invoke.mockReset();
	invoke.mockResolvedValue({ ok: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const remember = (id: string, input: Record<string, unknown>, result: string, isError = false): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: 1,
		content: JSON.stringify({ toolName: "remember", input, result, isError }),
		meta: { toolName: "remember" },
	}) as ChatMessage;

describe("Remembered row (wave 22)", () => {
	it("a saved note shows Remembered with an Undo that asks the helper to undo that note", async () => {
		act(() =>
			root.render(
				<ToolMessageBlock
					isRunActive={false}
					messages={[remember("a", { action: "add", text: "Prefers short answers" }, "Remembered: Prefers short answers [m-1]")]}
				/>,
			),
		);
		expect(container.textContent).toContain("Remembered: Prefers short answers");
		const undo = [...container.querySelectorAll("button")].find((b) => b.textContent === "Undo");
		expect(undo).toBeTruthy();
		await act(async () => undo?.click());
		expect(invoke).toHaveBeenCalledWith("memory_undo_item", { id: "m-1" });
		expect(container.textContent).toMatch(/undone/i);
	});

	it("wave 25: with a note id and an operation id, Undo uses the operation id and the row hides both", async () => {
		act(() =>
			root.render(
				<ToolMessageBlock
					isRunActive={false}
					messages={[remember("a2", { action: "change", id: "m-1", text: "x" }, "Remembered: Likes green tea [m-1] [op-77]")]}
				/>,
			),
		);
		expect(container.textContent).toContain("Remembered: Likes green tea");
		expect(container.textContent).not.toContain("m-1");
		expect(container.textContent).not.toContain("op-77");
		const undo = [...container.querySelectorAll("button")].find((b) => b.textContent === "Undo");
		await act(async () => undo?.click());
		expect(invoke).toHaveBeenCalledWith("memory_undo_item", { id: "op-77" });
	});

	it("a failed save shows Not saved with the reason, and no Undo", () => {
		act(() =>
			root.render(
				<ToolMessageBlock
					isRunActive={false}
					messages={[remember("b", { action: "add", text: "x" }, "Not saved: Memory is full (20 KB limit for this book). Delete something first.")]}
				/>,
			),
		);
		expect(container.textContent).toContain("Not saved: Memory is full");
		expect(container.textContent).not.toContain("Remembered");
		expect([...container.querySelectorAll("button")].some((b) => b.textContent === "Undo")).toBe(false);
	});

	it("a note still being saved never says Remembered yet", () => {
		const pending = {
			id: "c",
			sessionId: "s",
			role: "tool",
			createdAt: 1,
			content: JSON.stringify({ toolName: "remember", input: { action: "add", text: "Likes tea" } }),
			meta: { toolName: "remember", hookEventName: "tool_call_start" },
		} as ChatMessage;
		act(() => root.render(<ToolMessageBlock isRunActive={true} messages={[pending]} />));
		expect(container.textContent).not.toContain("Remembered");
		expect(container.textContent).toMatch(/saving/i);
	});

	it("a forgotten note shows Forgot with the delete note", () => {
		act(() =>
			root.render(
				<ToolMessageBlock
					isRunActive={false}
					messages={[remember("d", { action: "forget", id: "m-2" }, "Forgot: Likes tea [m-2]. Not in future chats; this chat still has it.")]}
				/>,
			),
		);
		expect(container.textContent).toContain("Forgot: Likes tea");
		expect(container.textContent).toContain("this chat still has it");
	});
});
