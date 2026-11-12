// @vitest-environment jsdom
//
// Wave 13, item 21: if the import call fails after some sessions were already
// imported, the ones that worked stay listed and the list refreshes. The error
// is shown as its own line, not as a made-up failed session.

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

describe("import sessions dialog, RPC failure after partial success", () => {
	it("keeps the sessions that were imported and refreshes the list", async () => {
		invoke.mockImplementation(async (command: string) => {
			if (command === "list_importable_sessions") {
				return { installedTools: ["codex"], sessions: [session("a", "First chat"), session("b", "Second chat")] };
			}
			if (command === "import_sessions") {
				// One session finishes, then the call itself breaks.
				for (const h of handlers) {
					h({ index: 0, total: 2, result: { tool: "codex", sourceId: "a", ok: true, title: "First chat", sessionId: "x" } });
				}
				throw new Error("connection lost");
			}
			return undefined;
		});
		const onImported = vi.fn();
		await act(async () =>
			root.render(<ImportSessionsDialog onImported={onImported} onOpenChange={() => {}} open />),
		);
		await tick();
		await click("Select all sessions");
		await click("Import 2");
		await tick();
		expect(body()).toContain("Imported 1 session");
		expect(body()).toContain("connection lost");
		expect(body()).not.toContain("No sessions were imported");
		expect(onImported).toHaveBeenCalledTimes(1);
	});
});
