// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

describe("ToolApprovalPanel", () => {
	it("keeps the command closed and never prints script fragments in the sentence", () => {
		act(() =>
			root.render(
				<ToolApprovalPanel
					items={[
						{
							requestId: "r1",
							sessionId: "s1",
							createdAt: new Date().toISOString(),
							toolCallId: "c1",
							toolName: "run_commands",
							input: {
								commands: [
									"Remove-Item -Path (Join-Path $dir 'verify.mjs'), (Join-Path $dir 'x.test.mjs') -Force",
								],
							},
						},
					]}
					onApprove={() => {}}
					onReject={() => {}}
					pendingActions={{}}
					requestErrors={{}}
				/>,
			),
		);
		const sentence = container.querySelector('[data-testid="approval-touch-line"]')?.textContent ?? "";
		expect(sentence).not.toMatch(/[$()]|Join-Path/);
		const details = container.querySelector<HTMLDetailsElement>('[data-testid="approval-command"]');
		expect(details?.open).toBe(false);
		expect(details?.textContent).toContain("Show the command");
		const labels = [...container.querySelectorAll("button")].map((b) => b.textContent);
		expect(labels).toContain("Yes, do it");
		expect(labels).toContain("Don't do it");
		expect(labels).toContain("No, tell it what to do differently");
		expect(container.querySelector('[data-testid="approval-question"]')?.textContent).toMatch(/^Allow Rogue Agent to .+\?$/);
	});
});
