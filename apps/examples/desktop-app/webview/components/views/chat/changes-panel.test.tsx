// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChangeView } from "@/lib/file-changes";

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: vi.fn() },
}));

// @pierre/diffs' custom element adopts constructable stylesheets, which jsdom
// does not implement.
CSSStyleSheet.prototype.replaceSync ??= function replaceSync() {} as never;

import { ChangesPanel } from "./changes-panel";

let container: HTMLDivElement;
let root: Root;

const change = (over: Partial<FileChangeView>): FileChangeView => ({
	id: "c1",
	seq: 0,
	sessionId: "s1",
	tool: "editor",
	path: "C:\\proj\\a.txt",
	op: "modify",
	beforeSize: 3,
	afterSize: 4,
	undoable: true,
	at: "2026-10-25T00:00:00.000Z",
	status: "applied",
	diskState: "matches_after",
	...over,
});

function makeClient(changes: FileChangeView[]) {
	return {
		list: vi.fn(async () => ({ enabled: true, changes })),
		content: vi.fn(async () => ({
			result: "ok" as const,
			before: "old\n",
			after: "new\n",
			binary: false,
			truncated: false,
		})),
		revert: vi.fn(async (_s: string, _c: string, force?: boolean) =>
			force
				? { result: "reverted" as const, forced: true }
				: { result: "conflict" as const, diskState: "modified" as const },
		),
		revertAll: vi.fn(async (_s: string, force?: boolean) =>
			force
				? { result: "done" as const, reverted: ["c1", "c2"] }
				: {
						result: "conflict" as const,
						conflicts: [{ changeId: "c1", path: "a", diskState: "modified" }],
					},
		),
	};
}

async function flush() {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

function buttonByText(text: string): HTMLButtonElement | undefined {
	return [...container.querySelectorAll("button")].find((b) =>
		b.textContent?.includes(text),
	) as HTMLButtonElement | undefined;
}

function buttonByLabel(label: string): HTMLButtonElement | undefined {
	return [...container.querySelectorAll("button[aria-label]")].find(
		(b) => b.getAttribute("aria-label") === label,
	) as HTMLButtonElement | undefined;
}

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	if (!("ResizeObserver" in globalThis)) {
		Object.assign(globalThis, {
			ResizeObserver: class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		});
	}
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("ChangesPanel", () => {
	it("lists changes newest first with status and relative paths", async () => {
		const client = makeClient([
			change({ id: "c1", seq: 0, path: "C:\\proj\\a.txt" }),
			change({ id: "c2", seq: 1, path: "C:\\proj\\b.txt", op: "create" }),
		]);
		await act(async () => {
			root.render(
				<ChangesPanel client={client} cwd="C:\\proj" onClose={() => {}} sessionId="s1" />,
			);
		});
		await flush();
		const rows = [...container.querySelectorAll("li[data-change-id]")];
		expect(rows.map((r) => r.getAttribute("data-change-id"))).toEqual([
			"c2",
			"c1",
		]);
		expect(rows[0]?.textContent).toContain("Created");
		expect(rows[0]?.textContent).toContain("b.txt");
		expect(container.textContent).toContain("2 active changes");
		expect(buttonByText("Undo all changes in this task")).toBeDefined();
	});

	it("warns about a user edit and asks before replacing it", async () => {
		const client = makeClient([change({ diskState: "modified" })]);
		await act(async () => {
			root.render(<ChangesPanel client={client} onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		expect(container.textContent).toContain(
			"This file changed after the agent's edit",
		);
		await act(async () => buttonByText("Undo this change")?.click());
		// No write yet: the panel asks first.
		expect(client.revert).not.toHaveBeenCalled();
		expect(container.textContent).toContain("Replace the newer edits");
		await act(async () => buttonByText("Undo anyway")?.click());
		await flush();
		expect(client.revert).toHaveBeenCalledWith("s1", "c1", true);
		expect(container.textContent).toContain("recovery folder");
	});

	it("clears the orange warning once the user chose Keep my edits, and asks again on Undo", async () => {
		const client = makeClient([change({ diskState: "modified" })]);
		await act(async () => {
			root.render(<ChangesPanel client={client} onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		const warn = "This file changed after the agent's edit";
		expect(container.textContent).toContain(warn);
		await act(async () => buttonByText("Undo this change")?.click());
		await act(async () => buttonByText("Keep my edits")?.click());
		expect(container.textContent).not.toContain(warn);
		expect(container.textContent).not.toContain("Replace the newer edits");
		expect(client.revert).not.toHaveBeenCalled();
		// Undo is still guarded: it asks again.
		await act(async () => buttonByText("Undo this change")?.click());
		expect(container.textContent).toContain("Replace the newer edits");
		expect(container.textContent).toContain(warn);
	});

	it("undo all reports a conflict, then offers Undo anyway", async () => {
		const client = makeClient([change({})]);
		await act(async () => {
			root.render(<ChangesPanel client={client} onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		await act(async () => buttonByText("Undo all changes in this task")?.click());
		await flush();
		expect(client.revertAll).toHaveBeenCalledWith("s1", false);
		expect(container.textContent).toContain("Nothing was undone");
		await act(async () => buttonByText("Undo anyway")?.click());
		await flush();
		expect(client.revertAll).toHaveBeenLastCalledWith("s1", true);
		expect(container.textContent).toContain("Undid 2 changes.");
	});

	it("shows interrupted changes as uncertain and disables undo when blocked", async () => {
		const client = makeClient([
			change({
				id: "c1",
				seq: 0,
				laterChangeId: "c2",
				diskState: "modified",
			}),
			change({
				id: "c2",
				seq: 1,
				status: "uncertain",
				uncertainStep: "apply",
				diskState: "matches_after",
			}),
		]);
		await act(async () => {
			root.render(<ChangesPanel client={client} onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		const rows = [...container.querySelectorAll("li[data-change-id]")];
		expect(rows[0]?.getAttribute("data-status")).toBe("uncertain");
		expect(rows[0]?.textContent).toContain("Interrupted, not confirmed");
		expect(container.textContent).toContain("1 interrupted");
		const olderUndo = [...(rows[1]?.querySelectorAll("button") ?? [])].find((b) =>
			b.textContent?.includes("Undo this change"),
		) as HTMLButtonElement;
		expect(olderUndo.disabled).toBe(true);
		expect(rows[1]?.textContent).toContain("Undo that one first");
	});

	it("draws the diff only when a row is opened", async () => {
		const client = makeClient([change({})]);
		await act(async () => {
			root.render(<ChangesPanel client={client} onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		// The review card reads the text once to count lines; no diff is drawn.
		expect(container.querySelector("[data-testid='commentable-diff']")).toBeNull();
		expect(container.textContent).not.toContain("Loading what changed");
		const toggle = container.querySelector(
			"button[aria-expanded]",
		) as HTMLButtonElement;
		await act(async () => toggle.click());
		await flush();
		expect(client.content).toHaveBeenCalledWith("s1", "c1");
	});

	it("says so when tracking is unavailable", async () => {
		const client = makeClient([]);
		client.list.mockResolvedValue({ enabled: false, changes: [] });
		await act(async () => {
			root.render(<ChangesPanel client={client} onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		expect(container.textContent).toContain("Change tracking is off");
	});

	it("does not keep showing an undone change's lines, and tells the header to refresh", async () => {
		const client = makeClient([
			change({ id: "c1", status: "reverted", revertedAt: "2026-10-25T00:01:00.000Z" }),
		]);
		const onChanged = vi.fn();
		await act(async () => {
			root.render(
				<ChangesPanel client={client} onChanged={onChanged} onClose={() => {}} sessionId="s1" />,
			);
		});
		await flush();
		const toggle = container.querySelector(
			"button[aria-expanded]",
		) as HTMLButtonElement;
		await act(async () => toggle.click());
		await flush();
		expect(container.querySelector("[data-testid=undone-note]")).not.toBeNull();
		expect(container.textContent).toContain("This change was undone");
		// No diff body for an undone change.
		expect(container.textContent).not.toContain("new");
	});

	it("notifies the header after an undo-all and scrolls the confirm row into view", async () => {
		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;
		const client = makeClient([change({ diskState: "modified" })]);
		const onChanged = vi.fn();
		await act(async () => {
			root.render(
				<ChangesPanel client={client} onChanged={onChanged} onClose={() => {}} sessionId="s1" />,
			);
		});
		await flush();
		await act(async () => buttonByText("Undo this change")?.click());
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		await act(async () => buttonByText("Undo all changes in this task")?.click());
		await flush();
		expect(onChanged).toHaveBeenCalled();
	});

	it("shows a review card with a headline and flags on risky files (R1)", async () => {
		const client = makeClient([
			change({ id: "a", path: "C:\\proj\\package.json" }),
			change({ id: "b", seq: 1, path: "C:\\proj\\.env", op: "create" }),
		]);
		await act(async () => {
			root.render(<ChangesPanel client={client} cwd="C:\\proj" onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		await flush();
		const headline = container.querySelector("[data-testid='review-headline']");
		expect(headline?.textContent).toContain("Changed 2 files (1 new, 1 edited)");
		expect(headline?.textContent).toContain("2 things worth a look");
		expect(container.querySelector("[data-flag='secret']")).not.toBeNull();
		expect(container.querySelector("[data-flag='dependencies']")).not.toBeNull();
	});

	it("rejects a whole file newest edit first, and accepts a file (R3)", async () => {
		const client = makeClient([
			change({ id: "old", seq: 1 }),
			change({ id: "new", seq: 2 }),
			change({ id: "other", seq: 3, path: "C:\\proj\\b.txt" }),
		]);
		client.revert = vi.fn(async () => ({ result: "reverted" as const }));
		await act(async () => {
			root.render(<ChangesPanel client={client} cwd="C:\\proj" onClose={() => {}} sessionId="s1" />);
		});
		await flush();
		await flush();
		await act(async () => buttonByLabel("Reject C:\\proj\\a.txt")?.click());
		await flush();
		expect(client.revert.mock.calls.map((c) => c[1])).toEqual(["new", "old"]);
		await act(async () => buttonByLabel("Accept C:\\proj\\b.txt")?.click());
		const rows = [...container.querySelectorAll("[data-testid='review-file']")];
		expect(rows.find((r) => r.textContent?.includes("b.txt"))?.getAttribute("data-accepted")).toBe("true");
	});

	it("collects line comments and sends them as one message (R2)", async () => {
		const client = makeClient([change({})]);
		const sent: string[] = [];
		await act(async () => {
			root.render(
				<ChangesPanel client={client} cwd="C:\\proj" onClose={() => {}} onSendComments={(m) => sent.push(m)} sessionId="s1" />,
			);
		});
		await flush();
		await act(async () =>
			(container.querySelector("button[aria-expanded]") as HTMLButtonElement).click(),
		);
		await flush();
		await act(async () => buttonByText("Comment on lines")?.click());
		await act(async () => buttonByLabel("Comment on line 1")?.click());
		const box = container.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
			setter?.call(box, "Use a clearer name");
			box.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => buttonByText("Add comment")?.click());
		expect(container.querySelector("[data-testid='comment-bar']")?.textContent).toContain("1 comment ready");
		await act(async () => buttonByText("Send 1 to the agent")?.click());
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain("a.txt");
		expect(sent[0]).toContain("Use a clearer name");
		expect(container.querySelector("[data-testid='comment-bar']")).toBeNull();
	});
});
