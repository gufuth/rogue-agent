// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
	readAnimateMascot,
	useAnimateMascot,
	writeAnimateMascot,
} from "./environment";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
	return <span data-testid="animate">{String(useAnimateMascot())}</span>;
}

describe("Animate mascot preference", () => {
	afterEach(() => window.localStorage.clear());

	it("defaults on and persists the user's choice", () => {
		expect(readAnimateMascot()).toBe(true);
		writeAnimateMascot(false);
		expect(window.localStorage.getItem("rogue.animateMascot")).toBe("off");
		expect(readAnimateMascot()).toBe(false);
	});

	it("updates subscribers when toggled", () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() => root.render(<Probe />));
		expect(host.textContent).toBe("true");
		act(() => writeAnimateMascot(false));
		expect(host.textContent).toBe("false");
		act(() => writeAnimateMascot(true));
		expect(host.textContent).toBe("true");
		act(() => root.unmount());
		host.remove();
	});
});
