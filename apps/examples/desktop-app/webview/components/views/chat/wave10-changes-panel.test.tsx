// @vitest-environment jsdom
//
// Wave 10, item 10: acceptance belongs to the content that was accepted, and a
// slow refresh never overwrites a newer one.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChangeView } from "@/lib/file-changes";

vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke: vi.fn() } }));
CSSStyleSheet.prototype.replaceSync ??= function replaceSync() {} as never;

import { ChangesPanel } from "./changes-panel";

let container: HTMLDivElement;
let root: Root;

const change = (over: Partial<FileChangeView>): FileChangeView => ({
	id: "c1",
	seq: 0,
	sessionId: "s1",
	tool: "editor",
	path: "/proj/a.txt",
	op: "modify",
	beforeSize: 3,
	afterSize: 4,
	undoable: true,
	at: "2026-10-25T00:00:00.000Z",
	status: "applied",
	diskState: "matches_after",
	...over,
});

const contentOk = async () => ({
	result: "ok" as const,
	before: "old\n",
	after: "new\n",
	binary: false,
	truncated: false,
});

async function flush() {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}
const label = (l: string) =>
	[...container.querySelectorAll("button[aria-label]")].find(
		(b) => b.getAttribute("aria-label") === l,
	) as HTMLButtonElement | undefined;

const acceptBtn = () =>
	[...container.querySelectorAll<HTMLButtonElement>("button[aria-label]")].find((b) =>
		b.getAttribute("aria-label")?.startsWith("Accept "),
	);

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
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.useRealTimers();
});

describe("wave 10, item 10: ChangesPanel", () => {
	it("an accepted file is un-accepted when the agent edits it again", async () => {
		let changes = [change({ id: "one", seq: 1 })];
		const client = {
			list: vi.fn(async () => ({ enabled: true, changes })),
			content: vi.fn(contentOk),
			revert: vi.fn(),
			revertAll: vi.fn(),
		};
		await act(async () => {
			root.render(
				<ChangesPanel client={client as never} onClose={() => {}} sessionId="s1" />,
			);
		});
		await flush();
		await flush();
		await act(async () => acceptBtn()?.click());
		const row = () => container.querySelector("[data-testid='review-file']");
		expect(row()?.getAttribute("data-accepted")).toBe("true");
		changes = [change({ id: "one", seq: 1 }), change({ id: "two", seq: 2 })];
		await act(async () => {
			vi.advanceTimersByTime(4000);
		});
		await flush();
		await flush();
		expect(row()?.getAttribute("data-accepted")).toBe("false");
		expect(acceptBtn()).toBeDefined();
	});

	it("a slow older refresh never replaces a newer answer", async () => {
		let release: (v: unknown) => void = () => {};
		const slow = new Promise((resolve) => {
			release = resolve;
		});
		let calls = 0;
		const client = {
			list: vi.fn(async () => {
				calls += 1;
				if (calls === 1) return slow as never;
				return { enabled: true, changes: [change({ id: "fresh", path: "/proj/fresh.txt" })] };
			}),
			content: vi.fn(contentOk),
			revert: vi.fn(),
			revertAll: vi.fn(),
		};
		await act(async () => {
			root.render(
				<ChangesPanel client={client as never} onClose={() => {}} sessionId="s1" />,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(4000);
		});
		await flush();
		await flush();
		expect(container.textContent).toContain("fresh.txt");
		await act(async () => {
			release({ enabled: true, changes: [change({ id: "stale", path: "/proj/stale.txt" })] });
		});
		await flush();
		await flush();
		expect(container.textContent).toContain("fresh.txt");
		expect(container.textContent).not.toContain("stale.txt");
	});
});
