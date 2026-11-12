// @vitest-environment jsdom

// Wave 15, items 13 and 16: About shows the version and a plain "If something
// breaks" line. Red first.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AboutContent } from "./about-view";

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: {
		invoke: vi.fn(async () => ({ appVersion: "1.0.0" })),
		subscribe: vi.fn(() => () => {}),
	},
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 15: About screen", () => {
	it("shows the version next to the build", async () => {
		await act(async () => root.render(<AboutContent />));
		const version = container.querySelector('[data-testid="about-version"]');
		expect(version?.textContent).toBe("Version 1.0.0");
		expect(
			container.querySelector('[data-testid="about-build"]')?.textContent,
		).toContain("Build");
	});

	it("says what to do if something breaks, without an email address", async () => {
		await act(async () => root.render(<AboutContent />));
		const support = container.querySelector('[data-testid="about-support"]');
		const text = support?.textContent ?? "";
		expect(text).toContain("If something breaks");
		expect(text).toContain("%LOCALAPPDATA%\\RogueAgent\\cline");
		expect(text).toContain("Export");
		expect(text).toContain("Claude Code");
		expect(text).not.toMatch(/@/);
	});
});
