// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { ToolMessageBlock } from "./tool-message-block";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const edit = (id: string, path: string): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: 1,
		content: JSON.stringify({ toolName: "editor", input: { path, old_text: "a", new_text: "b" }, result: {} }),
	}) as ChatMessage;

const bad = (id: string, command = "npm test"): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: 1,
		content: JSON.stringify({ toolName: "run_commands", input: { commands: [command] }, result: "boom", isError: true }),
	}) as ChatMessage;

describe("ToolMessageBlock calm rules", () => {
	it("offers one Open changes for a group of edits, not one per file", () => {
		act(() =>
			root.render(<ToolMessageBlock isRunActive={false} messages={[edit("a", "a.ts"), edit("b", "b.ts"), edit("c", "c.ts")]} />),
		);
		const buttons = [...container.querySelectorAll("button")].filter((b) => b.textContent === "Open changes");
		expect(buttons).toHaveLength(1);
		expect(container.querySelectorAll('[data-testid="file-change-row"]')).toHaveLength(3);
	});

	it("puts Try to fix on the latest red row only", () => {
		act(() => root.render(<ToolMessageBlock fixOnlyId="y" isRunActive={false} messages={[bad("x"), bad("y", "npm run build")]} />));
		const fixes = container.querySelectorAll('[data-testid="try-to-fix"]');
		expect(fixes).toHaveLength(1);
		// Every failed row wears the red fill; only the latest offers the fix.
		const rows = container.querySelectorAll('[data-testid="failed-step-row"]');
		expect(rows).toHaveLength(2);
	});

	it("keeps Try to fix on every failed row when no single row is chosen", () => {
		act(() => root.render(<ToolMessageBlock isRunActive={false} messages={[bad("x"), bad("y", "npm run build")]} />));
		expect(container.querySelectorAll('[data-testid="try-to-fix"]')).toHaveLength(2);
	});
});
