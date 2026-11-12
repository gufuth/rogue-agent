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
	path: "C:\proj\a.txt",
	op: "modify",
	beforeSize: 3,
	afterSize: 4,
	undoable: true,
	at: "2026-10-25T00:00:00.000Z",
	status: "applied",
	diskState: "matches_after",
};

const okContent = {
	result: "ok" as const,
	before: "old\n",
	after: "new\n",
	binary: false,
	truncated: false,
};

function client(content: () => Promise<unknown>) {
	return {
		list: vi.fn(async () => ({ enabled: true, changes: [change] })),
		content: vi.fn(content),
		revert: vi.fn(),
		revertAll: vi.fn(),
	};
}

async function flush() {
	await act(async () => {
		for (let i = 0; i < 6; i += 1) await Promise.resolve();
	});
}
const retryButton = () =>
	[...container.querySelectorAll("button")].find((b) => b.textContent === "Retry");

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
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 13, item 20: changes panel does not remember a failed read", () => {
	it("says it could not read the file and offers Retry; Retry asks again and clears the message", async () => {
		let fail = true;
		const c = client(async () => {
			if (fail) throw new Error("sidecar busy");
			return okContent;
		});
		await act(async () => {
			root.render(<ChangesPanel client={c as never} cwd="C:\proj" onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		expect(container.textContent).toContain("Could not read");
		const callsBefore = c.content.mock.calls.length;
		expect(retryButton()).toBeDefined();
		fail = false;
		await act(async () => retryButton()?.click());
		await flush();
		expect(c.content.mock.calls.length).toBeGreaterThan(callsBefore);
		expect(container.textContent).not.toContain("Could not read");
	});
});
