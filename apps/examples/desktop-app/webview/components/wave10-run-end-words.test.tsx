// @vitest-environment jsdom
//
// Wave 10, item 8: a run that failed is never shown as green "Ready".
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/chat-schema";
import { RunProgressBar } from "./run-progress-bar";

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

const messages = [
	{ id: "u1", role: "user", content: "fix it", createdAt: Date.now() - 5000 },
] as ChatMessage[];

function wordFor(status: string) {
	act(() =>
		root.render(
			<RunProgressBar
				agentsRunning={0}
				messages={messages}
				pendingApprovals={0}
				pendingQuestions={0}
				status={status}
				streaming={false}
			/>,
		),
	);
	const el = container.querySelector('[data-testid="state-word"]');
	return { text: el?.textContent, cls: el?.className ?? "" };
}

describe("wave 10, item 8: run-end words are distinct", () => {
	it("failed reads Failed in the failure colour, never green", () => {
		for (const status of ["failed", "error"]) {
			const w = wordFor(status);
			expect(w.text).toBe("Failed");
			expect(w.cls).toContain("text-calm-fail");
			expect(w.cls).not.toContain("text-calm-done");
		}
	});
	it("cancelled reads Stopped, not Ready and not green", () => {
		const w = wordFor("cancelled");
		expect(w.text).toBe("Stopped");
		expect(w.cls).not.toContain("text-calm-done");
		expect(w.cls).not.toContain("text-calm-fail");
	});
	it("completed reads Done in green", () => {
		const w = wordFor("completed");
		expect(w.text).toBe("Done");
		expect(w.cls).toContain("text-calm-done");
	});
	it("idle still reads Ready", () => {
		expect(wordFor("idle").text).toBe("Ready");
	});
});
