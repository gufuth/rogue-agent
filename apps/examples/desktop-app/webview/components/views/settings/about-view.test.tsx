// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROGUE_BUILD_NUMBER } from "@/lib/build-info";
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

describe("AboutContent", () => {
	// Wave 15 (adapted): the old test said the inherited 0.0.48 must never show.
	// The product now has its own version (1.0.0), shown beside the build.
	it("shows a build identifier and the product version, never the inherited one", async () => {
		await act(async () => root.render(<AboutContent />));
		const text = container.textContent ?? "";
		expect(container.querySelector('[data-testid="about-build"]')?.textContent)
			.toContain(`Build ${ROGUE_BUILD_NUMBER}`);
		expect(text).toContain("Version 1.0.0");
		expect(text).not.toContain("0.0.48");
	});
	it("names Cline only in the licenses line", async () => {
		await act(async () => root.render(<AboutContent />));
		const licenses = container.querySelector('[data-testid="about-licenses"]');
		expect(licenses?.textContent).toContain("Cline");
		const rest = (container.textContent ?? "").replace(
			licenses?.textContent ?? "",
			"",
		);
		expect(rest).not.toContain("Cline");
	});
	it("stages the hero figure with the tagline and caption", async () => {
		await act(async () => root.render(<AboutContent />));
		const identity = container.querySelector('[data-testid="about-identity"]');
		const fig = identity?.querySelector('[data-testid="rogue-figure"]');
		expect(fig?.getAttribute("data-figure")).toBe("hero");
		expect(identity?.textContent).toContain(
			"Independent of everyone else. Accountable to you.",
		);
		// Removed at the owner's request (Nov 4): never approved by him.
		expect(identity?.textContent).not.toContain("go do something else");
		expect(identity?.textContent).toContain(
			"Built to work. Not to make a scene.",
		);
	});
	it("puts the one-line description under the product name, not in the stage", async () => {
		await act(async () => root.render(<AboutContent />));
		const sub = container.querySelector('[data-testid="about-runs-local"]');
		expect(sub?.textContent).toBe(
			"An independent desktop agent. Working on your behalf.",
		);
		const identity = container.querySelector('[data-testid="about-identity"]');
		expect(identity?.contains(sub ?? null)).toBe(false);
		expect(identity?.querySelectorAll("p")).toHaveLength(2);
	});
	it("says plainly that updates are manual", async () => {
		await act(async () => root.render(<AboutContent />));
		expect(
			container.querySelector('[data-testid="about-updates"]')?.textContent,
		).toContain("Updates are manual. Rogue Agent doesn't check for new releases.");
	});
});
