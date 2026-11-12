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

const bad = (id: string) =>
	({
		id,
		sessionId: "s",
		role: "tool",
		createdAt: 1,
		content: JSON.stringify({ toolName: "run_commands", input: { commands: ["npm test"] }, result: "boom", isError: true }),
		meta: { toolName: "run_commands" },
	}) as unknown as ChatMessage;

describe("RecoveredSteps, continued kind (wave 13, item 17)", () => {
	it("does not say the step was retried when it was only left behind", () => {
		act(() => root.render(<RecoveredSteps kind="continued" messages={[bad("a")]} />));
		const text = container.textContent ?? "";
		expect(text).toContain("1 earlier failure, work continued");
		expect(text).not.toContain("retried");
	});
});
