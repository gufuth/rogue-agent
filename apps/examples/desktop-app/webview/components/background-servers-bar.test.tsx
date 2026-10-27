// @vitest-environment jsdom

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
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	invoke.mockReset();
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("BackgroundServersBar", () => {
	it("shows nothing when no servers are running", async () => {
		invoke.mockResolvedValue({ commands: [] });
		await act(async () => root.render(<BackgroundServersBar />));
		expect(container.querySelector("[data-testid=background-servers]")).toBeNull();
	});

	it("lists running servers and stops one", async () => {
		let list = [
			server("cline-command-a", 11, "npm run dev"),
			server("cline-command-b", 22, "python -m http.server"),
		];
		invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
			if (command === "list_background_commands") return { commands: list };
			if (command === "stop_background_command") {
				list = list.filter((item) => item.id !== args?.id);
				return { stopped: true };
			}
			return undefined;
		});
		await act(async () => root.render(<BackgroundServersBar />));
		const toggle = container.querySelector("button");
		expect(toggle?.textContent).toContain("2 servers the agent started are running");
		await act(async () => toggle?.click());
		expect(container.textContent).toContain("npm run dev");
		expect(container.textContent).toContain("running 2 min");
		const stop = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Stop npm run dev"]',
		);
		await act(async () => stop?.click());
		expect(invoke).toHaveBeenCalledWith("stop_background_command", {
			id: "cline-command-a",
		});
		expect(container.textContent).not.toContain("npm run dev");
		expect(container.querySelector("button")?.textContent).toContain(
			"1 server the agent started is running",
		);
	});

	it("shows why a stop failed", async () => {
		invoke.mockImplementation(async (command: string) => {
			if (command === "list_background_commands")
				return { commands: [server("cline-command-a", 11, "node server.js")] };
			return { stopped: false, reason: "That process already ended." };
		});
		await act(async () => root.render(<BackgroundServersBar />));
		await act(async () => container.querySelector("button")?.click());
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('button[aria-label="Stop node server.js"]')
				?.click(),
		);
		expect(container.textContent).toContain("That process already ended.");
	});
});
