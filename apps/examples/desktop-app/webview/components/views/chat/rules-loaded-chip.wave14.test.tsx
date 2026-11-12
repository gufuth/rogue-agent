// @vitest-environment jsdom
//
// Wave 14, item 33: the rules chip asks about the chat's own workspace and forgets the
// previous project's list when the workspace changes.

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

describe("wave 14, item 33: rules chip is scoped to the chat's workspace", () => {
	it("asks the helper for that workspace and drops the old list when the workspace changes", async () => {
		invoke.mockImplementation(async (_cmd: string, args?: { workspacePath?: string }) =>
			args?.workspacePath === "/a"
				? { workspaceRoot: "/a", rules: [{ name: "AGENTS.md", path: "/a/AGENTS.md", instructions: "x" }] }
				: { workspaceRoot: "/b", rules: [] },
		);
		await act(async () => root.render(<RulesLoadedChip workspaceRoot="/a" />));
		await openChip();
		expect(invoke).toHaveBeenCalledWith("list_user_instruction_configs", { workspacePath: "/a" });
		expect(text()).toContain("AGENTS.md");

		invoke.mockImplementation(() => new Promise(() => {}));
		await act(async () => root.render(<RulesLoadedChip workspaceRoot="/b" />));
		// Project A's files are gone at once, before project B answers.
		expect(text()).not.toContain("AGENTS.md");
	});
});
