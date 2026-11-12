// @vitest-environment jsdom
//
// Wave 14, item 32: if anything fails after the first write, the panel does not keep
// showing the old level. It marks the level unknown and reads it again.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectTools } from "@/components/project-tools";

const desktopMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	subscribe: vi.fn(() => () => undefined),
	subscribeTransportState: vi.fn(() => () => undefined),
}));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: desktopMocks }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	desktopMocks.invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

const radios = () => [...document.querySelectorAll<HTMLElement>("[role='radio']")];
const settle = () =>
	act(async () => {
		for (let i = 0; i < 8; i += 1) await Promise.resolve();
	});

describe("wave 14, item 32: TrustPanel after a failure past the first write", () => {
	it("marks the level unknown (nothing selected) when the read-back fails, and offers a re-check", async () => {
		let mode = "guarded";
		let reads = 0;
		let failReads = false;
		desktopMocks.invoke.mockImplementation(async (cmd: string, args?: { mode?: string }) => {
			if (cmd === "get_access_settings") {
				reads += 1;
				if (failReads) throw new Error("helper busy");
				return { mode };
			}
			if (cmd === "set_access_settings") {
				mode = args?.mode ?? mode;
				failReads = true; // the write lands, then every read fails
				return undefined;
			}
			return undefined;
		});
		await act(async () => root.render(<ProjectTools onClose={() => undefined} tool="trust" />));
		await settle();
		const go = radios().find((r) => r.getAttribute("aria-checked") !== "true" && r.textContent?.toLowerCase().includes("go"));
		expect(go).toBeDefined();
		await act(async () => go?.click());
		await settle();
		expect(radios().filter((r) => r.getAttribute("aria-checked") === "true")).toHaveLength(0);
		expect(document.body.textContent).toMatch(/could not confirm|not sure/i);
		expect(reads).toBeGreaterThanOrEqual(3); // initial, read-back, and the automatic re-read

		failReads = false;
		const recheck = [...document.querySelectorAll("button")].find((b) => /check again/i.test(b.textContent ?? ""));
		expect(recheck).toBeDefined();
		await act(async () => recheck?.click());
		await settle();
		expect(radios().filter((r) => r.getAttribute("aria-checked") === "true")).toHaveLength(1);
		expect(document.body.textContent).not.toMatch(/could not confirm/i);
	});
});
