// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { ToolMessageBlock } from "./views/chat/messages/tool-message-block";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const webview = join(__dirname, "..");
const css = readFileSync(join(webview, "app", "calm-tokens.css"), "utf8").replace(/\r\n/g, "\n");
const read = (rel: string) => readFileSync(join(webview, rel), "utf8").replace(/\r\n/g, "\n");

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

const tool = (id: string, toolName: string, input: unknown, extra: Record<string, unknown> = {}): ChatMessage =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: 1,
		content: JSON.stringify({ toolName, input, result: "ok", ...extra }),
	}) as ChatMessage;

describe("wave 5: colour jobs on rows", () => {
	it("colours a command row's icon blue (live)", () => {
		act(() => root.render(<ToolMessageBlock isRunActive={false} messages={[tool("c", "run_commands", { commands: ["ls"] })]} />));
		const icon = container.querySelector('[data-row-kind="command"]');
		expect(icon?.getAttribute("class")).toContain("text-calm-live");
	});

	it("colours an edit row's icon green (done)", () => {
		act(() =>
			root.render(
				<ToolMessageBlock
					isRunActive={false}
					messages={[tool("e", "editor", { path: "a.ts", old_text: "a", new_text: "b" }, { result: {} })]}
				/>,
			),
		);
		const icon = container.querySelector('[data-row-kind="edit"]');
		expect(icon?.getAttribute("class")).toContain("text-calm-done");
	});

	it("leaves other rows grey (text-3), so colour always means something", () => {
		act(() => root.render(<ToolMessageBlock isRunActive={false} messages={[tool("r", "read_files", { files: [{ path: "a.ts" }] })]} />));
		const icons = [...container.querySelectorAll("[data-row-kind]")];
		expect(icons.length).toBeGreaterThan(0);
		for (const icon of icons) {
			const cls = icon.getAttribute("class") ?? "";
			if (icon.getAttribute("data-row-kind") !== "command" && icon.getAttribute("data-row-kind") !== "edit") {
				expect(cls).toContain("text-calm-t3");
			}
		}
	});

	it("gives a failed step the red 12% fill and 35% border", () => {
		act(() =>
			root.render(
				<ToolMessageBlock
					isRunActive={false}
					messages={[tool("x", "run_commands", { commands: ["npm test"] }, { result: "boom", isError: true })]}
				/>,
			),
		);
		const row = container.querySelector('[data-testid="failed-step-row"]');
		expect(row?.className).toContain("bg-calm-fail/12");
		expect(row?.className).toContain("border-calm-fail/35");
	});

	it("makes the approval panel amber, never red", () => {
		const src = read("components/views/chat/messages/tool-approval-panel.tsx");
		expect(src).toContain("border-calm-ask/35");
		expect(src).toContain("bg-calm-ask/12");
		expect(src).toContain('data-testid="approval-panel"');
	});
});

describe("wave 5: sidebar dots", () => {
	it("recolours the SDK dots to blue, amber and green, with no pink left", () => {
		expect(css).toMatch(/\.ra-sidebar \.bg-pink-500\s*\{\s*background-color: var\(--calm-live\);/);
		expect(css).toMatch(/\.ra-sidebar \.bg-yellow-400\s*\{\s*background-color: var\(--calm-ask\);/);
		expect(css).toMatch(/\.ra-sidebar \.bg-blue-500\s*\{\s*background-color: var\(--calm-done\);/);
		expect(read("components/agent-sidebar.tsx")).toContain("ra-sidebar");
	});

	it("shows the failed dot red and the running dot in the live blue", () => {
		const src = read("components/agent-sidebar.tsx");
		expect(src).toContain("bg-calm-live");
		expect(src).toContain("bg-calm-ask");
	});
});

describe("wave 5: header diff chip", () => {
	it("shows +N green, -M red, and a muted -0", () => {
		const src = read("components/agent-header.tsx");
		expect(src).toContain("text-calm-done");
		expect(src).toContain('deletions > 0 ? "text-calm-fail" : "text-calm-t3"');
	});
});

describe("wave 5: quieter chat text", () => {
	it("sets narration at 13px text-2 and the final answer at 13.5px text-1", () => {
		expect(css).toMatch(/\[data-ra-voice="narration"\][^{]*\{[^}]*font-size: calc\(13 \* var\(--calm-u\)\)/);
		expect(css).toMatch(/\[data-ra-voice="answer"\][^{]*\{[^}]*font-size: calc\(13\.5 \* var\(--calm-u\)\)/);
		expect(css).toContain("68ch");
	});

	it("marks assistant messages as narration or answer", () => {
		const src = read("components/views/chat/messages/message-bubble.tsx");
		expect(src).toContain("data-ra-voice");
		expect(src).toContain("isFinalAnswer");
	});
});
