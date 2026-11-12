// @vitest-environment jsdom
//
// Wave 13, item 20: if the rule files cannot be read, the chip says so and
// offers Retry. It no longer reports "No AGENTS.md or rule files found", which
// is a different statement.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { RulesLoadedChip } from "./rules-loaded-chip";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	if (!("ResizeObserver" in globalThis)) {
		Object.assign(globalThis, {
			ResizeObserver: class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		});
	}
	invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const GOOD = {
	workspaceRoot: "/w",
	rules: [{ name: "AGENTS.md", path: "/w/AGENTS.md", instructions: "x" }],
};

async function openChip() {
	const chip = container.querySelector<HTMLButtonElement>('[data-testid="rules-loaded-chip"]');
	await act(async () => chip?.click());
	for (let i = 0; i < 4; i += 1) await act(async () => Promise.resolve());
}
const text = () => document.body.textContent ?? "";

describe("wave 13, item 20: rules chip failure", () => {
	it("says it could not read the files, not that there are none", async () => {
		invoke.mockRejectedValue(new Error("sidecar down"));
		await act(async () => root.render(<RulesLoadedChip />));
		await openChip();
		expect(text()).toContain("Could not read the rule files");
		expect(text()).not.toContain("No AGENTS.md or rule files found");
	});

	it("Retry asks again and shows the list", async () => {
		invoke.mockRejectedValueOnce(new Error("sidecar down"));
		invoke.mockResolvedValue(GOOD);
		await act(async () => root.render(<RulesLoadedChip />));
		await openChip();
		const retry = [...document.querySelectorAll("button")].find((b) => b.textContent === "Retry");
		expect(retry).toBeDefined();
		await act(async () => retry?.click());
		for (let i = 0; i < 4; i += 1) await act(async () => Promise.resolve());
		expect(text()).toContain("AGENTS.md");
		expect(text()).not.toContain("Could not read");
	});

	it("keeps the last good list when a later read fails", async () => {
		invoke.mockResolvedValueOnce(GOOD);
		await act(async () => root.render(<RulesLoadedChip />));
		await openChip();
		expect(text()).toContain("AGENTS.md");
		invoke.mockRejectedValue(new Error("sidecar down"));
		// Close and reopen to trigger a reload.
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="rules-loaded-chip"]');
		await act(async () => chip?.click());
		await openChip();
		expect(text()).toContain("AGENTS.md");
		expect(text()).toContain("Could not read the rule files");
	});
});
