// @vitest-environment jsdom
//
// Wave 10, item 9: a failed session search and a failed server check are said
// out loud, each with a Retry, and the native pid sync is recorded only after
// it succeeds.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const desktopMocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: desktopMocks }));

import { BackgroundServersBar } from "@/components/background-servers-bar";
import { SessionCommandBar } from "@/components/session-command-bar";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	desktopMocks.invoke.mockReset();
	HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
	HTMLElement.prototype.setPointerCapture = vi.fn();
	HTMLElement.prototype.releasePointerCapture = vi.fn();
	HTMLElement.prototype.scrollIntoView = vi.fn();
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function changeInput(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	await act(async () => {
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
const wait = (ms: number) =>
	act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});

describe("wave 10, item 9: session search failure", () => {
	it("says the search failed and offers Retry instead of 'No matching session history'", async () => {
		desktopMocks.invoke
			.mockRejectedValueOnce(new Error("index busy"))
			.mockResolvedValue([]);
		await act(async () => {
			root.render(
				<SessionCommandBar onOpenChange={vi.fn()} onOpenSession={vi.fn()} open />,
			);
		});
		const input = document.querySelector<HTMLInputElement>("[cmdk-input]");
		await changeInput(input as HTMLInputElement, "needle");
		await wait(240);
		expect(document.body.textContent).toContain("Search failed");
		expect(document.body.textContent).not.toContain("No matching session history");
		const retry = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Retry"),
		);
		expect(retry).toBeDefined();
		await act(async () => {
			retry?.click();
		});
		await wait(240);
		expect(document.body.textContent).not.toContain("Search failed");
		expect(desktopMocks.invoke).toHaveBeenCalledTimes(2);
	});
});

describe("wave 10, item 9: background servers bar", () => {
	const server = {
		id: "a",
		pid: 11,
		kind: "left-running" as const,
		label: "npm run dev",
		startedAtMs: Date.now() - 120_000,
		logPath: "",
	};

	it("shows a failure to check, with Retry, even when nothing was listed", async () => {
		desktopMocks.invoke.mockRejectedValue(new Error("hub down"));
		await act(async () => root.render(<BackgroundServersBar />));
		expect(container.textContent).toContain("Could not check running servers");
		desktopMocks.invoke.mockReset();
		desktopMocks.invoke.mockResolvedValue({ commands: [] });
		const retry = [...container.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Retry"),
		);
		await act(async () => {
			retry?.click();
		});
		expect(container.textContent).not.toContain("Could not check running servers");
	});

	it("records the synced pid key only after the native sync succeeds", async () => {
		(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
		let syncCalls = 0;
		desktopMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "list_background_commands") return { commands: [server] };
			if (command === "set_background_servers") {
				syncCalls += 1;
				if (syncCalls === 1) throw new Error("native shell busy");
				return undefined;
			}
			return undefined;
		});
		vi.useFakeTimers();
		await act(async () => root.render(<BackgroundServersBar />));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(5_100);
		});
		vi.useRealTimers();
		delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
		// First sync failed, so the next poll must try again.
		expect(syncCalls).toBeGreaterThanOrEqual(2);
	});
});
