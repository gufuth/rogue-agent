// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { MemorySettings } from "./memory-settings";

// Wave 23, item 2: the Memory on/off switch was cut off at the right edge.
// The text block must be allowed to shrink and the switch must never shrink,
// otherwise a long line pushes the switch out of the window.
describe("Memory screen header layout (wave 23)", () => {
	it("lets the text shrink and keeps the switch whole", async () => {
		Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
		invoke.mockResolvedValue({
			enabled: true,
			about: { corrupt: false, items: [] },
			projects: [],
			inUse: { used: 0, total: 0 },
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () => root.render(<MemorySettings />));
		await act(async () => {
			for (let i = 0; i < 8; i += 1) await Promise.resolve();
		});
		const sw = container.querySelector('[aria-label="Memory on"]') as HTMLElement;
		expect(sw).toBeTruthy();
		const row = sw.closest(".justify-between") as HTMLElement;
		expect(row).toBeTruthy();
		const text = row.firstElementChild as HTMLElement;
		expect(text.className).toMatch(/min-w-0/);
		const holder = sw.closest(".shrink-0") as HTMLElement;
		expect(holder).toBeTruthy();
		expect(row.contains(holder)).toBe(true);
		// Wave 24: the live app showed the switch touching the window edge and the
		// text touching the sidebar, because this page skipped the shared page
		// frame (the one every other settings page uses) that supplies the gutter.
		expect(sw.closest('[class*="px-(--page-px)"]')).toBeTruthy();
		await act(async () => root.unmount());
		container.remove();
	});
});
