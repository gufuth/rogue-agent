// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { WelcomeSetupNotice } from "./welcome-setup-notice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Wave 15, item 10 (C8): the first-run notice names the real way in: the OpenRouter key. */
describe("wave 15: first-run notice", () => {
	it("says to add an OpenRouter key, not to sign in with Cline", async () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<WelcomeSetupNotice onOpenModelSettings={() => undefined} onOpenSetup={() => undefined} />);
		});
		const text = host.textContent ?? "";
		expect(text).not.toMatch(/sign in with cline/i);
		expect(text).toMatch(/OpenRouter key/);
		await act(async () => root.unmount());
		host.remove();
	});
});
