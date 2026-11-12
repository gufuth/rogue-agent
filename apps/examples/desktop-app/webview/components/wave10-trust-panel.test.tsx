// @vitest-environment jsdom
//
// Wave 10, item 10: trust changes are one at a time, read back from the app,
// and the real result is shown.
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
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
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
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	});
async function open() {
	await act(async () =>
		root.render(<ProjectTools onClose={() => undefined} tool="trust" />),
	);
	await settle();
}

describe("wave 10, item 10: TrustPanel", () => {
	it("takes one change at a time and shows what the app now says", async () => {
		let mode = "guarded";
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		desktopMocks.invoke.mockImplementation(async (cmd: string, args?: { mode?: string }) => {
			if (cmd === "get_access_settings") return { mode };
			if (cmd === "set_access_settings") {
				await gate;
				mode = args?.mode ?? mode;
				return undefined;
			}
			return undefined;
		});
		await open();
		const go = radios().find((r) => r.textContent?.toLowerCase().includes("go"));
		const guarded = radios().find((r) => r !== go && r.getAttribute("aria-checked") === "true");
		expect(go).toBeDefined();
		expect(guarded).toBeDefined();
		await act(async () => go?.click());
		await act(async () => guarded?.click());
		await act(async () => go?.click());
		const sets = () =>
			desktopMocks.invoke.mock.calls.filter(([c]) => c === "set_access_settings");
		expect(sets()).toHaveLength(1);
		await act(async () => release());
		await settle();
		await settle();
		const reads = desktopMocks.invoke.mock.calls.filter(([c]) => c === "get_access_settings");
		expect(reads.length).toBeGreaterThanOrEqual(2);
	});

	it("says so when the app did not keep the change", async () => {
		desktopMocks.invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "get_access_settings") return { mode: "guarded" };
			return undefined;
		});
		await open();
		const go = radios().find((r) => r.getAttribute("aria-checked") !== "true" && r.textContent?.toLowerCase().includes("go"));
		await act(async () => go?.click());
		await settle();
		await settle();
		expect(document.body.textContent).toContain("did not keep");
		expect(go?.getAttribute("aria-checked")).not.toBe("true");
	});
});
