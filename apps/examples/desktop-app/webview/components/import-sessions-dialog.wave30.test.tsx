// @vitest-environment jsdom
//
// Wave 30, claim 1: an import that never finishes must not trap the person in
// the dialog. A Close button works while importing, and a late finish after
// closing still refreshes the history without flipping a reopened dialog.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, subscribe } = vi.hoisted(() => ({
	invoke: vi.fn(),
	subscribe: vi.fn(() => () => undefined),
}));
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
	invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const click = async (label: string) => {
	const el = [
		...document.querySelectorAll<HTMLElement>("button, [role=checkbox]"),
	].find(
		(b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
	);
	expect(el, label).toBeDefined();
	await act(async () => el?.click());
};
const tick = async () => {
	for (let i = 0; i < 6; i += 1) await act(async () => Promise.resolve());
};

describe("import sessions dialog, stuck import", () => {
	it("can be closed while the import is still running", async () => {
		let finish: (value: unknown) => void = () => {};
		invoke.mockImplementation(async (command: string) => {
			if (command === "list_importable_sessions") {
				return { installedTools: ["codex"], sessions: [session("a", "First chat")] };
			}
			if (command === "import_sessions") {
				return await new Promise((resolve) => {
					finish = resolve;
				});
			}
			return undefined;
		});
		const onImported = vi.fn();
		const onOpenChange = vi.fn();
		await act(async () =>
			root.render(
				<ImportSessionsDialog onImported={onImported} onOpenChange={onOpenChange} open />,
			),
		);
		await tick();
		await click("Select all sessions");
		await click("Import 1");
		await tick();
		expect(document.body.textContent).toContain("Importing");

		await click("Close");
		expect(onOpenChange).toHaveBeenCalledWith(false);

		await act(async () =>
			finish({ results: [{ tool: "codex", sourceId: "a", ok: true, title: "First chat", sessionId: "x" }] }),
		);
		await tick();
		expect(onImported).toHaveBeenCalledTimes(1);
	});
});
