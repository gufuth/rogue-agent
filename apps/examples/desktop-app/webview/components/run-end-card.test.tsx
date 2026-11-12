// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunEndCard } from "./run-end-card";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	window.localStorage.clear();
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const summary = {
	durationMs: 90_000,
	costUsd: 0.04,
	filesChanged: 2,
	additions: 5,
	deletions: 1,
	sentence: "I made the page.",
	paths: ["C:/proj/index.html"],
	runId: "u",
	endedAt: Date.now() - 120_000,
};

describe("RunEndCard (wave 7: one line, buttons live in the pane)", () => {
	it("says Done in 1:30 with a link to the pane, and carries no buttons", () => {
		act(() => root.render(<RunEndCard summary={summary} />));
		expect(container.querySelector('[data-testid="run-end-line"]')?.textContent).toBe("Done in 1:30");
		expect(container.querySelector('[data-testid="open-pane-link"]')).not.toBeNull();
		expect(container.querySelector('[data-testid="open-result"]')).toBeNull();
		expect(container.querySelector('[data-testid="roll-back"]')).toBeNull();
		expect(container.querySelector('[data-testid="see-changes"]')).toBeNull();
	});

	it("the link opens the pane", () => {
		window.localStorage.setItem("ra.progressPane.open", "0");
		act(() => root.render(<RunEndCard summary={summary} />));
		act(() => container.querySelector<HTMLButtonElement>('[data-testid="open-pane-link"]')?.click());
		expect(window.localStorage.getItem("ra.progressPane.open")).toBe("1");
	});
});
