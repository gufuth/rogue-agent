// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChangeView } from "@/lib/file-changes";

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: vi.fn() },
}));
CSSStyleSheet.prototype.replaceSync ??= function replaceSync() {} as never;

import { ChangesPanel } from "./changes-panel";

let container: HTMLDivElement;
let root: Root;

const change: FileChangeView = {
	id: "c1",
	seq: 0,
	sessionId: "s1",
	tool: "editor",
	path: "C:\proj\old-session-file.txt",
	op: "modify",
	beforeSize: 3,
	afterSize: 4,
	undoable: true,
	at: "2026-10-25T00:00:00.000Z",
	status: "applied",
	diskState: "matches_after",
};
const content = { result: "ok" as const, before: "old\n", after: "new\n", binary: false, truncated: false };

async function flush() {
	await act(async () => {
		for (let i = 0; i < 6; i += 1) await Promise.resolve();
	});
}

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	if (!("ResizeObserver" in globalThis)) {
		Object.assign(globalThis, {
			ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		});
	}
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 14, item 27: the changes panel drops everything from the previous session", () => {
	it("switching to another session clears the old rows at once and never offers them for the new session", async () => {
		const list = vi.fn(async (sid: string) => {
			if (sid === "s1") return { enabled: true, changes: [change] };
			return new Promise(() => {}); // the new session has not answered yet
		});
		const client = { list, content: vi.fn(async () => content), revert: vi.fn(), revertAll: vi.fn() };
		await act(async () => {
			root.render(<ChangesPanel client={client as never} cwd="C:\proj" onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		expect(container.textContent).toContain("old-session-file.txt");

		await act(async () => {
			root.render(<ChangesPanel client={client as never} cwd="C:\proj" onClose={() => {}} sessionId="s2" />);
		});
		expect(container.textContent).not.toContain("old-session-file.txt");
		expect(client.revert).not.toHaveBeenCalled();
	});

	it("an 'Undo anyway' question and its notice from session one do not follow you into session two", async () => {
		const list = vi.fn(async (sid: string) => {
			if (sid === "s1") return { enabled: true, changes: [change] };
			return new Promise(() => {});
		});
		const client = {
			list,
			content: vi.fn(async () => content),
			revert: vi.fn(),
			revertAll: vi.fn(async () => ({ result: "conflict", conflicts: ["C:\proj\old-session-file.txt"] })),
		};
		await act(async () => {
			root.render(<ChangesPanel client={client as never} cwd="C:\proj" onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		const undoAllBtn = [...container.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Undo all changes"),
		);
		await act(async () => undoAllBtn?.click());
		await flush();
		const anyway = () =>
			[...container.querySelectorAll("button")].find((b) => b.textContent === "Undo anyway");
		expect(anyway()).toBeDefined();

		await act(async () => {
			root.render(<ChangesPanel client={client as never} cwd="C:\proj" onClose={() => {}} sessionId="s2" />);
		});
		expect(anyway()).toBeUndefined();
		expect(container.querySelector('[role="status"]')).toBeNull();
	});
});
