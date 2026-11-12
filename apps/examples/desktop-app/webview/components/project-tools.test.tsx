// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notesArgs, ProjectTools } from "@/components/project-tools";
import { resetGuardedStorageMemoryForTests } from "@/lib/guarded-storage";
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

describe("wave 9, item 7: Notes never lose the person's text", () => {
	const loaded = {
		yours: "Run bun test.",
		learned: "",
		path: "C:/work/app/AGENTS.md",
		exists: true,
	};

	async function openNotes(onClose = vi.fn()) {
		await act(async () => {
			root.render(
				<ProjectTools
					onClose={onClose}
					projectLabel="app"
					tool="notes"
					workspacePath="C:/work/app"
				/>,
			);
		});
		await vi.waitFor(() =>
			expect(document.getElementById("notes-yours")).not.toBeNull(),
		);
		return onClose;
	}

	async function type(value: string) {
		const box = document.getElementById("notes-yours") as HTMLTextAreaElement;
		const setter = Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			setter?.call(box, value);
			box.dispatchEvent(new Event("input", { bubbles: true }));
		});
	}

	const buttonWith = (re: RegExp) =>
		[...document.querySelectorAll("button")].find((b) =>
			re.test(b.textContent ?? ""),
		) as HTMLButtonElement | undefined;

	it("keeps the editor, the text and a working retry when a save fails", async () => {
		desktopMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "write_project_notes") throw new Error("EACCES: nope");
			return loaded;
		});
		await openNotes();
		await type("my long new notes");
		await act(async () => buttonWith(/^Save notes$/)?.click());
		await vi.waitFor(() => expect(document.body.textContent).toMatch(/could not save/i));

		const box = document.getElementById("notes-yours") as HTMLTextAreaElement;
		expect(box).not.toBeNull();
		expect(box.value).toBe("my long new notes");
		expect(document.body.textContent).not.toContain("EACCES");
		const retry = buttonWith(/Save notes|Try saving again/);
		expect(retry?.disabled).toBe(false);
	});

	it("shows unsaved changes, and runs only one save at a time", async () => {
		let release: (v: unknown) => void = () => {};
		desktopMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "write_project_notes")
				return new Promise((resolve) => {
					release = resolve;
				});
			return loaded;
		});
		await openNotes();
		expect(document.body.textContent).not.toMatch(/not saved yet/i);
		await type("edited");
		expect(document.body.textContent).toMatch(/not saved yet/i);

		await act(async () => buttonWith(/^Save notes$|^Saving/)?.click());
		await act(async () => buttonWith(/^Save notes$|^Saving/)?.click());
		const writes = desktopMocks.invoke.mock.calls.filter(
			([c]) => c === "write_project_notes",
		);
		expect(writes).toHaveLength(1);
		expect(buttonWith(/Saving/)?.disabled).toBe(true);

		await act(async () => release({ ...loaded, yours: "edited" }));
		await vi.waitFor(() => expect(document.body.textContent).not.toMatch(/not saved yet/i));
	});

	it("asks before closing with unsaved edits", async () => {
		desktopMocks.invoke.mockResolvedValue(loaded);
		const onClose = await openNotes();
		await type("something I would hate to lose");
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(onClose).not.toHaveBeenCalled();
		expect(document.body.textContent).toMatch(/not saved/i);
		const keep = buttonWith(/Keep editing/);
		expect(keep).toBeTruthy();
		await act(async () => keep?.click());
		expect(onClose).not.toHaveBeenCalled();
		expect((document.getElementById("notes-yours") as HTMLTextAreaElement).value).toBe(
			"something I would hate to lose",
		);

		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		await act(async () => buttonWith(/Discard and close/)?.click());
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("closes straight away when nothing is unsaved", async () => {
		desktopMocks.invoke.mockResolvedValue(loaded);
		const onClose = await openNotes();
		await act(async () => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("says so when the file changed elsewhere and keeps the text on screen", async () => {
		desktopMocks.invoke.mockImplementation(async (command: string) =>
			command === "write_project_notes"
				? { ...loaded, yours: "theirs", conflict: { backupPath: "C:/work/app/AGENTS.md.my-unsaved.txt" } }
				: loaded,
		);
		await openNotes();
		await type("mine");
		await act(async () => buttonWith(/^Save notes$/)?.click());
		await vi.waitFor(() => expect(document.body.textContent).toMatch(/changed/i));
		expect((document.getElementById("notes-yours") as HTMLTextAreaElement).value).toBe("mine");
		expect(document.body.textContent).toContain("AGENTS.md.my-unsaved.txt");
		expect(buttonWith(/Save over it/)).toBeTruthy();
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

describe("wave 9, item 9: unsaved Notes text survives a crash", () => {
	const loaded = {
		yours: "Run bun test.",
		learned: "",
		path: "C:/work/app/AGENTS.md",
		exists: true,
	};
	beforeEach(() => {
		window.localStorage.clear();
		resetGuardedStorageMemoryForTests();
		desktopMocks.invoke.mockImplementation(async () => loaded);
	});

	async function openNotes(onClose = vi.fn()) {
		await act(async () => {
			root.render(
				<ProjectTools
					onClose={onClose}
					projectLabel="app"
					tool="notes"
					workspacePath="C:/work/app"
				/>,
			);
		});
		await vi.waitFor(() =>
			expect(document.getElementById("notes-yours")).not.toBeNull(),
		);
	}
	async function type(value: string) {
		const box = document.getElementById("notes-yours") as HTMLTextAreaElement;
		const setter = Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			setter?.call(box, value);
			box.dispatchEvent(new Event("input", { bubbles: true }));
		});
	}
	const buttonWith = (re: RegExp) =>
		[...document.querySelectorAll("button")].find((b) =>
			re.test(b.textContent ?? ""),
		) as HTMLButtonElement | undefined;

	it("brings back typed text after the window was killed, and says so", async () => {
		await openNotes();
		await type("Unsaved thought");
		// Killed: the panel never got to close or save.
		await act(async () => root.render(null));
		await openNotes();
		const box = document.getElementById("notes-yours") as HTMLTextAreaElement;
		expect(box.value).toBe("Unsaved thought");
		expect(document.body.textContent).toMatch(/brought back/i);
		expect(document.body.textContent).toMatch(/not saved yet/i);
	});

	it("forgets the draft once the notes are saved", async () => {
		await openNotes();
		await type("Saved thought");
		desktopMocks.invoke.mockImplementation(async (command: string) =>
			command === "write_project_notes"
				? { ...loaded, yours: "Saved thought" }
				: loaded,
		);
		await act(async () => buttonWith(/^Save notes$/)?.click());
		await vi.waitFor(() => expect(buttonWith(/^Save notes$/)?.disabled).toBe(false));
		await act(async () => root.render(null));
		desktopMocks.invoke.mockImplementation(async () => ({
			...loaded,
			yours: "Saved thought",
		}));
		await openNotes();
		expect(document.body.textContent).not.toMatch(/brought back/i);
	});

	it("forgets the draft when the person chose Discard and close", async () => {
		const onClose = vi.fn();
		await openNotes(onClose);
		await type("Throw this away");
		await act(async () => {
			(document.querySelector('[data-slot="dialog-close"], button[aria-label="Close"]') as
				| HTMLElement
				| null)?.click();
		});
		await act(async () => buttonWith(/Discard and close/)?.click());
		await act(async () => root.render(null));
		await openNotes();
		const box = document.getElementById("notes-yours") as HTMLTextAreaElement;
		expect(box.value).toBe("Run bun test.");
	});
});

// Added in wave 9: Notes now keeps unsaved text in storage, so every test in
// this file starts with nothing left over from the one before it.
afterEach(() => {
	window.localStorage.clear();
	resetGuardedStorageMemoryForTests();
});
