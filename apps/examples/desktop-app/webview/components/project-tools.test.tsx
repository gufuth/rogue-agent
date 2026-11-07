// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notesArgs, ProjectTools } from "@/components/project-tools";
import { PrivacyContent } from "@/components/views/settings/privacy-view";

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

describe("notesArgs", () => {
	it("sends the folder when there is one and nothing otherwise", () => {
		expect(notesArgs(" C:/work/app ")).toEqual({
			workspacePath: "C:/work/app",
		});
		expect(notesArgs("")).toEqual({});
		expect(notesArgs(undefined)).toEqual({});
	});
});

describe("ProjectTools notes", () => {
	it("reads and saves the notes of the folder it was opened for", async () => {
		desktopMocks.invoke.mockImplementation(async (command: string) => ({
			yours: "Run bun test.",
			learned: "",
			path: "C:/work/app/AGENTS.md",
			exists: true,
			command,
		}));
		await act(async () => {
			root.render(
				<ProjectTools
					onClose={vi.fn()}
					projectLabel="app"
					tool="notes"
					workspacePath="C:/work/app"
				/>,
			);
		});
		await vi.waitFor(() =>
			expect(desktopMocks.invoke).toHaveBeenCalledWith("read_project_notes", {
				workspacePath: "C:/work/app",
			}),
		);
		expect(document.body.textContent).toContain("Project notes: app");

		const save = await vi.waitFor(() => {
			const button = [...document.querySelectorAll("button")].find(
				(b) => b.textContent === "Save notes",
			);
			expect(button).toBeDefined();
			return button as HTMLButtonElement;
		});
		await act(async () => {
			save.click();
			await Promise.resolve();
		});
		expect(desktopMocks.invoke).toHaveBeenCalledWith(
			"write_project_notes",
			expect.objectContaining({ workspacePath: "C:/work/app" }),
		);
	});
});

describe("Settings > Privacy", () => {
	it("shows what leaves this machine", async () => {
		desktopMocks.invoke.mockResolvedValue({ telemetryAvailable: false });
		await act(async () => {
			root.render(<PrivacyContent />);
		});
		const list = container.querySelector('[data-testid="privacy-notes"]');
		expect(container.textContent).toContain("What leaves this machine");
		await vi.waitFor(() =>
			expect(list?.textContent).toContain(
				"Off. This install sends no usage reports.",
			),
		);
		expect(list?.textContent).toContain("Stays on this computer");
	});
});
