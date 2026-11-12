// @vitest-environment jsdom
//
// Wave 14, item 29: after a lost connection the dialog does not claim which sessions were
// not imported, and the done view lists the sessions that did finish.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, subscribe, handlers } = vi.hoisted(() => {
	const handlers: Array<(payload: unknown) => void> = [];
	return {
		invoke: vi.fn(),
		handlers,
		subscribe: vi.fn((_event: string, handler: (payload: unknown) => void) => {
			handlers.push(handler);
			return () => undefined;
		}),
	};
});
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke, subscribe } }));
vi.mock("@/hooks/chat-session/constants", () => ({
	getInitialChatConfig: () => ({ provider: "p", model: "m" }),
}));

import { ImportSessionsDialog } from "@/components/import-sessions-dialog";

let container: HTMLDivElement;
let root: Root;

const session = (sourceId: string, title: string) => ({
	tool: "codex" as const,
	sourceId,
	sourcePath: `/s/${sourceId}`,
	title,
	cwd: "/w",
	startedAtMs: 1,
	updatedAtMs: 2,
	messageCount: 3,
});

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
	handlers.length = 0;
	invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const body = () => document.body.textContent ?? "";
const click = async (label: string) => {
	const el = [...document.querySelectorAll<HTMLElement>("button, [role=checkbox]")].find(
		(b) => b.textContent?.includes(label) || b.getAttribute("aria-label") === label,
	);
	expect(el, label).toBeDefined();
	await act(async () => el?.click());
};
const tick = async () => {
	for (let i = 0; i < 6; i += 1) await act(async () => Promise.resolve());
};

describe("wave 14, item 29: import dialog wording after a lost connection", () => {
	it("says completion could not be confirmed and lists the finished sessions", async () => {
		invoke.mockImplementation(async (command: string) => {
			if (command === "list_importable_sessions") {
				return { installedTools: ["codex"], sessions: [session("a", "First chat"), session("b", "Second chat")] };
			}
			if (command === "import_sessions") {
				for (const h of handlers) {
					h({ index: 0, total: 2, result: { tool: "codex", sourceId: "a", ok: true, title: "First chat", sessionId: "x" } });
				}
				throw new Error("connection lost");
			}
			return undefined;
		});
		await act(async () =>
			root.render(<ImportSessionsDialog onImported={() => {}} onOpenChange={() => {}} open />),
		);
		await tick();
		await click("Select all sessions");
		await click("Import 2");
		await tick();
		expect(body()).toMatch(/could not confirm/i);
		expect(body()).not.toContain("were not imported");
		expect(body()).toContain("First chat");
	});
});
