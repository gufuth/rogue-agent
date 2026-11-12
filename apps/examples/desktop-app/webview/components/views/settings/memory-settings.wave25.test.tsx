// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { MemorySettings } from "./memory-settings";

// Wave 25: Settings must show damaged project books, must not claim success
// when the helper said no, and must not promise that pinned notes always load.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const note = (id: string, text: string, pinned = false) => ({
	id,
	text,
	saved_at: Date.now(),
	source: "told" as const,
	kind: "preference",
	pinned,
});

let container: HTMLDivElement;
let root: Root;
let view: Record<string, unknown>;
const flush = async () =>
	act(async () => {
		for (let i = 0; i < 10; i += 1) await Promise.resolve();
	});
const button = (label: string) =>
	[...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

beforeEach(() => {
	invoke.mockReset();
	view = {
		enabled: true,
		about: { corrupt: false, items: [note("m-1", "Likes tea")] },
		projects: [
			{ key: "k1", label: "C:/work/ok", items: [note("m-2", "Uses pnpm")] },
			{ key: "k2", label: "k2", items: [], corrupt: true, message: "The memory file is damaged." },
		],
		inUse: { used: 1, total: 1 },
	};
	invoke.mockImplementation(async (cmd: string) => (cmd === "memory_get" ? view : { ok: true }));
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

describe("Memory screen (wave 25)", () => {
	it("shows a notice for a damaged project book instead of hiding it", async () => {
		await act(async () => root.render(<MemorySettings />));
		await flush();
		const alert = [...container.querySelectorAll('[role="alert"]')].map((e) => e.textContent).join(" ");
		expect(alert).toMatch(/damaged/i);
		expect(container.textContent).toContain("k2");
	});

	it("does not say Everything was forgotten when the helper refused", async () => {
		invoke.mockImplementation(async (cmd: string) =>
			cmd === "memory_get" ? view : cmd === "memory_clear" ? { ok: false, reason: "Could not clear memory: busy" } : { ok: true },
		);
		await act(async () => root.render(<MemorySettings />));
		await flush();
		await act(async () => button("Forget everything")?.click());
		await act(async () => button("Yes, forget everything")?.click());
		await flush();
		expect(container.textContent).not.toContain("Everything was forgotten");
		expect(container.textContent).toContain("Could not clear memory: busy");
	});

	it("shows the reason when Undo is refused and keeps the Undo offer honest", async () => {
		invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "memory_get") return view;
			if (cmd === "memory_delete") return { ok: true, note: "Deleted.", undo: { type: "restore" } };
			if (cmd === "memory_undo") return { ok: false, reason: "That note changed after this, so Undo was not applied." };
			return { ok: true };
		});
		await act(async () => root.render(<MemorySettings />));
		await flush();
		await act(async () => button("Delete")?.click());
		await flush();
		await act(async () => button("Undo")?.click());
		await flush();
		expect(container.textContent).toContain("That note changed after this");
		expect(container.textContent).not.toMatch(/^\s*Deleted\.\s*$/);
	});

	it("shows the reason when Pin fails", async () => {
		invoke.mockImplementation(async (cmd: string) =>
			cmd === "memory_get" ? view : cmd === "memory_pin" ? { ok: false, reason: "That note no longer exists." } : { ok: true },
		);
		await act(async () => root.render(<MemorySettings />));
		await flush();
		await act(async () => button("Pin")?.click());
		await flush();
		expect(container.textContent).toContain("That note no longer exists.");
	});

	it("does not promise that pinned notes always load, and says what is in use", async () => {
		view.inUse = { used: 1, total: 3 };
		await act(async () => root.render(<MemorySettings />));
		await flush();
		expect(container.textContent).not.toMatch(/always include/i);
		expect(container.textContent).toMatch(/pinned.*first/i);
	});
});
