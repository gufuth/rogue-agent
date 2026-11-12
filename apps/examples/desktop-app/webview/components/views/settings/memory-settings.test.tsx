// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { MemorySettings } from "./memory-settings";

const DAY = 86_400_000;
const view = (over: Record<string, unknown> = {}) => ({
	enabled: true,
	about: {
		corrupt: false,
		items: [
			{ id: "a1", text: "Prefers short answers", saved_at: Date.now() - 95 * DAY, source: "told", kind: "preference", pinned: false },
			{ id: "a2", text: "Likes tea", saved_at: Date.now() - 2 * DAY, source: "inferred", kind: "preference", pinned: true },
		],
	},
	projects: [
		{ key: "p1", label: "C:/work/app", items: [{ id: "p1a", text: "Tests run with bun", saved_at: Date.now(), source: "told", kind: "project_fact", pinned: false }] },
	],
	inUse: { used: 3, total: 3 },
	...over,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});
const settle = () =>
	act(async () => {
		for (let i = 0; i < 8; i += 1) await Promise.resolve();
	});
const btn = (label: string) => {
	const el = [...container.querySelectorAll("button")].find(
		(b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
	);
	expect(el, `button ${label}`).toBeTruthy();
	return el as HTMLButtonElement;
};

describe("Memory screen (wave 22)", () => {
	it("lists notes with age and source, grouped, with an N of M meter", async () => {
		invoke.mockResolvedValue(view());
		await act(async () => root.render(<MemorySettings />));
		await settle();
		const t = container.textContent ?? "";
		expect(t).toContain("About you");
		expect(t).toContain("Prefers short answers");
		expect(t).toContain("3 months ago");
		expect(t).toMatch(/told/i);
		expect(t).toMatch(/worked this out/i);
		expect(t).toContain("C:/work/app");
		expect(t).toContain("3 of 3 in use");
	});

	it("a damaged file is said out loud, not shown as empty", async () => {
		invoke.mockResolvedValue(view({ about: { corrupt: true, items: [], message: "The memory file is damaged. A copy was kept." } }));
		await act(async () => root.render(<MemorySettings />));
		await settle();
		expect(container.textContent).toMatch(/damaged/i);
	});

	it("delete removes the note and shows that this chat still has it, with Undo", async () => {
		invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "memory_delete") return { ok: true, note: "Not in future chats; this chat still has it.", undo: { type: "restore", item: {} } };
			return view();
		});
		await act(async () => root.render(<MemorySettings />));
		await settle();
		await act(async () => btn("Delete Prefers short answers").click());
		await settle();
		expect(invoke).toHaveBeenCalledWith("memory_delete", expect.objectContaining({ id: "a1", scope: "global" }));
		expect(container.textContent).toContain("Not in future chats; this chat still has it.");
		await act(async () => btn("Undo").click());
		await settle();
		expect(invoke).toHaveBeenCalledWith("memory_undo", expect.anything());
	});

	it("Forget everything asks first and only then clears", async () => {
		invoke.mockResolvedValue(view());
		await act(async () => root.render(<MemorySettings />));
		await settle();
		await act(async () => btn("Forget everything").click());
		expect(invoke).not.toHaveBeenCalledWith("memory_clear", expect.anything());
		await act(async () => btn("Yes, forget everything").click());
		await settle();
		expect(invoke).toHaveBeenCalledWith("memory_clear", expect.anything());
	});

	it("the on/off switch calls the sidecar", async () => {
		invoke.mockResolvedValue(view());
		await act(async () => root.render(<MemorySettings />));
		await settle();
		const sw = container.querySelector<HTMLInputElement>('[aria-label="Memory on"]');
		expect(sw).toBeTruthy();
		await act(async () => sw?.click());
		await settle();
		expect(invoke).toHaveBeenCalledWith("memory_set_enabled", { enabled: false });
	});

	it("saving an edit sends the new text", async () => {
		invoke.mockResolvedValue(view());
		await act(async () => root.render(<MemorySettings />));
		await settle();
		await act(async () => btn("Edit Likes tea").click());
		const input = container.querySelector<HTMLInputElement>('input[aria-label="Edit note"]');
		expect(input).toBeTruthy();
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input, "Likes green tea");
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => btn("Save").click());
		await settle();
		expect(invoke).toHaveBeenCalledWith("memory_update", expect.objectContaining({ id: "a2", text: "Likes green tea" }));
	});
});
