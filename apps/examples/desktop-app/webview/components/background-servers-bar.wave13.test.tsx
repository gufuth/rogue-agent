// @vitest-environment jsdom
//
// Wave 13, item 21: refreshes run one at a time. A slow older answer can no
// longer land after a newer one and put a stopped server back on screen, and
// the list of ids sent to the shell always comes from the latest answer.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { BackgroundServersBar } from "@/components/background-servers-bar";

let container: HTMLDivElement;
let root: Root;

const server = (id: string, pid: number, label: string) => ({
	id,
	pid,
	kind: "left-running" as const,
	label,
	startedAtMs: Date.now() - 120_000,
	logPath: "",
});

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.useFakeTimers();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	invoke.mockReset();
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.useRealTimers();
});

describe("BackgroundServersBar refreshes (wave 13, item 21)", () => {
	it("never has two list requests in flight, and the newest answer wins", async () => {
		const resolvers: Array<(v: unknown) => void> = [];
		let inFlight = 0;
		let maxInFlight = 0;
		invoke.mockImplementation(async (command: string) => {
			if (command !== "list_background_commands") return undefined;
			inFlight += 1;
			maxInFlight = Math.max(maxInFlight, inFlight);
			const answer = await new Promise((resolve) => resolvers.push(resolve));
			inFlight -= 1;
			return answer;
		});
		await act(async () => root.render(<BackgroundServersBar />));
		// The first request is still pending when the poll fires twice more.
		await act(async () => {
			vi.advanceTimersByTime(5_000);
			vi.advanceTimersByTime(5_000);
			await Promise.resolve();
		});
		expect(maxInFlight).toBe(1);
		// First answer (older) shows one server; the queued follow-up shows none.
		await act(async () => {
			resolvers[0]?.({ commands: [server("a", 1, "npm run dev")] });
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => {
			resolvers[1]?.({ commands: [] });
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(maxInFlight).toBe(1);
		expect(container.querySelector("[data-testid=background-servers]")).toBeNull();
	});
});
