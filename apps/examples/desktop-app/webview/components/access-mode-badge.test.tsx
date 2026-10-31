// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { ACCESS_CHANGED_EVENT, AccessModeBadge } from "./access-mode-badge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("AccessModeBadge", () => {
	afterEach(() => invoke.mockReset());

	it("states the mode in words and refreshes when it changes", async () => {
		invoke.mockResolvedValue({ mode: "full" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => root.render(<AccessModeBadge onOpen={() => undefined} />));
		expect(host.textContent).toBe("Full access");
		invoke.mockResolvedValue({ mode: "guarded" });
		await act(async () => {
			window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
		});
		expect(host.textContent).toBe("Guarded");
		await act(async () => root.unmount());
		host.remove();
	});
});
