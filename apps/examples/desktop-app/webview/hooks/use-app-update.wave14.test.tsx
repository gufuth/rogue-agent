// @vitest-environment jsdom
// Wave 14, item 24: this build has no update server, so it never pretends to check.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	toast: vi.fn(),
	dismiss: vi.fn(),
}));

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: mocks.invoke },
	isTauriAvailable: () => true,
}));
vi.mock("@/hooks/use-toast", () => ({ toast: mocks.toast }));

beforeEach(() => {
	vi.resetModules();
	mocks.invoke.mockReset().mockResolvedValue({ state: "idle" });
	mocks.toast.mockReset().mockReturnValue({ dismiss: mocks.dismiss });
	vi.stubEnv("NEXT_PUBLIC_ROGUE_UPDATES_OFF", "1");
});
afterEach(() => vi.unstubAllEnvs());

describe("wave 14: updates turned off in this build", () => {
	it("the menu check says plainly that updates arrive as a new installer", async () => {
		const { checkForUpdateAndNotify } = await import("./use-app-update");
		await checkForUpdateAndNotify();
		expect(mocks.invoke).not.toHaveBeenCalled();
		const shown = mocks.toast.mock.calls.map((c) => JSON.stringify(c[0])).join();
		expect(shown).toMatch(/new installer/i);
		expect(shown).not.toMatch(/up to date/i);
	});

	it("the background poll never asks the shell", async () => {
		vi.useFakeTimers();
		const { act, createElement } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { useAppUpdate } = await import("./use-app-update");
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		function Probe() {
			useAppUpdate();
			return null;
		}
		const root = createRoot(document.createElement("div"));
		await act(async () => root.render(createElement(Probe)));
		await vi.advanceTimersByTimeAsync(65_000);
		await act(async () => root.unmount());
		expect(mocks.invoke).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it("the background-service mismatch dialog says no update can be fetched here", async () => {
		const { resolveHubUpdateRestartDecision } = await import(
			"@/components/hub-update-required-helpers"
		);
		const decision = resolveHubUpdateRestartDecision({ state: "idle" });
		expect(decision.action).toBe("stay");
		expect(decision.action === "stay" && decision.hint).toMatch(/new installer/i);
	});
});
