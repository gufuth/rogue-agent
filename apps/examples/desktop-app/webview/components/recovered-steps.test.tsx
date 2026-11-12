// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { RecoveredSteps } from "./recovered-steps";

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

const bad = (id: string, command: string) =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: 1,
		content: JSON.stringify({ toolName: "run_commands", input: { commands: [command] }, result: "boom", isError: true }),
		meta: { toolName: "run_commands" },
	}) as unknown as ChatMessage;

describe("RecoveredSteps", () => {
	it("renders nothing when there is nothing to fold", () => {
		act(() => root.render(<RecoveredSteps messages={[]} />));
		expect(container.querySelector('[data-testid="recovered-steps"]')).toBeNull();
	});

	it("folds recovered failures into one grey line, with no red and no Try to fix", () => {
		act(() => root.render(<RecoveredSteps messages={[bad("a", "npm test"), bad("b", "npx serve")]} />));
		const el = container.querySelector('[data-testid="recovered-steps"]');
		expect(el?.textContent).toContain("2 steps retried, then worked");
		expect(el?.className).toContain("text-calm-t3");
		expect(el?.innerHTML).not.toMatch(/calm-fail|destructive|(?:text|bg|border)-red/);
		expect(container.querySelector('[data-testid="try-to-fix"]')).toBeNull();
		expect(container.querySelectorAll("li").length).toBeGreaterThan(0);
	});

	it("says step, not steps, for one", () => {
		act(() => root.render(<RecoveredSteps messages={[bad("a", "npm test")]} />));
		expect(container.textContent).toContain("1 step retried, then worked");
	});
});
