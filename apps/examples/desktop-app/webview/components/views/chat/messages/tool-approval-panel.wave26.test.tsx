// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolApprovalPanel } from "./tool-approval-panel";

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

// Wave 26: a memory save asks in plain words with Save / Skip.
describe("memory approval card (wave 26)", () => {
	it("shows 'Save this note' with Save and Skip, and no raw tool name", () => {
		const onApprove = vi.fn();
		const onReject = vi.fn();
		act(() =>
			root.render(
				<ToolApprovalPanel
					armDelayMs={0}
					items={[
						{
							requestId: "r1",
							sessionId: "s1",
							createdAt: new Date().toISOString(),
							toolCallId: "c1",
							toolName: "remember",
							input: { action: "add", text: "Prefers short commit messages", noteText: "Prefers short commit messages" },
						},
					]}
					onApprove={onApprove}
					onReject={onReject}
					pendingActions={{}}
					requestErrors={{}}
				/>,
			),
		);
		const q = container.querySelector('[data-testid="approval-question"]')?.textContent ?? "";
		expect(q).toContain("Save this note");
		expect(q).toContain("Prefers short commit messages");
		expect(container.textContent).not.toContain('tool "remember"');
		const buttons = [...container.querySelectorAll("button")];
		const save = buttons.find((b) => b.textContent === "Save");
		const skip = buttons.find((b) => b.textContent === "Skip");
		expect(save).toBeTruthy();
		expect(skip).toBeTruthy();
		act(() => save?.click());
		expect(onApprove).toHaveBeenCalledWith("r1");
		act(() => skip?.click());
		expect(onReject).toHaveBeenCalledWith("r1");
	});
});
