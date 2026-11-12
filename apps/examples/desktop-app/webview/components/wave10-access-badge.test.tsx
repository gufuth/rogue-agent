// @vitest-environment jsdom
//
// Wave 10, item 9: the access badge says so when it cannot read the mode.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { ACCESS_CHANGED_EVENT, AccessModeBadge } from "./access-mode-badge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(props: { compact?: boolean } = {}) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => root.render(<AccessModeBadge onOpen={() => undefined} {...props} />));
	return {
		host,
		done: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

describe("wave 10, item 9: access mode errors are not silence", () => {
	afterEach(() => invoke.mockReset());

	it("says the mode is unknown when it cannot be read", async () => {
		invoke.mockRejectedValue(new Error("hub down"));
		const m = await mount();
		expect(m.host.textContent).toContain("Access mode unknown");
		await m.done();
	});

	it("keeps the last mode but marks it stale when a refresh fails", async () => {
		invoke.mockResolvedValue({ mode: "full" });
		const m = await mount();
		expect(m.host.textContent).toBe("Full access");
		invoke.mockRejectedValue(new Error("hub down"));
		await act(async () => {
			window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
		});
		expect(m.host.textContent).toContain("Full access");
		expect(m.host.textContent).toContain("may be out of date");
		await m.done();
	});

	it("stays visible as a compact control when the sidebar is collapsed", async () => {
		invoke.mockResolvedValue({ mode: "guarded" });
		const m = await mount({ compact: true });
		const button = m.host.querySelector("button");
		expect(button).not.toBeNull();
		expect(button?.getAttribute("aria-label")).toContain("Guarded");
		expect(m.host.textContent).toBe("");
		await m.done();
	});
});
