// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckpointCompare, RestoreJournalEntry } from "@/lib/checkpoint-restore";
import { CheckpointRestoreDialog } from "./checkpoint-restore-dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const compareOk: CheckpointCompare = {
	sessionId: "s",
	checkpointRunCount: 1,
	files: [{ path: "a.txt", status: "modified", additions: 1, deletions: 1 } as never],
	total: 1,
};

const journalEntry: RestoreJournalEntry = {
	id: "r1",
	cwd: "/p",
	sessionId: "s",
	checkpointRunCount: 1,
	mode: "files",
	state: "finished",
} as never;

async function flush() {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

function button(label: RegExp): HTMLButtonElement | undefined {
	return [...document.body.querySelectorAll("button")].find((b) =>
		label.test(b.textContent ?? ""),
	) as HTMLButtonElement | undefined;
}

async function show(props: Partial<React.ComponentProps<typeof CheckpointRestoreDialog>>) {
	await act(async () => {
		root.render(
			<CheckpointRestoreDialog
				laterMessageCount={2}
				onCancel={() => {}}
				onConfirm={() => {}}
				runCount={1}
				{...props}
			/>,
		);
	});
	await flush();
}

describe("wave 9, item 6: the Revert button only works when the person has seen what it does", () => {
	it("is disabled while the file comparison is still running", async () => {
		await show({ onCompare: () => new Promise(() => {}) });
		expect(button(/^Revert$/)?.disabled).toBe(true);
	});

	it("is enabled once the comparison succeeded", async () => {
		await show({ onCompare: async () => compareOk });
		expect(button(/^Revert$/)?.disabled).toBe(false);
	});

	it("is disabled and shows a plain message with Retry when the comparison failed", async () => {
		const onCompare = vi
			.fn<(n: number) => Promise<CheckpointCompare>>()
			.mockRejectedValueOnce(new Error("spawn git ENOENT"))
			.mockResolvedValueOnce(compareOk);
		await show({ onCompare });
		expect(button(/^Revert$/)?.disabled).toBe(true);
		expect(document.body.textContent).not.toContain("ENOENT");
		expect(document.body.textContent).toMatch(/could not check/i);
		const retry = button(/^Try again$|^Retry$/);
		expect(retry).toBeTruthy();
		await act(async () => retry?.click());
		await flush();
		expect(onCompare).toHaveBeenCalledTimes(2);
		expect(button(/^Revert$/)?.disabled).toBe(false);
	});

	it("keeps working in a host that offers no comparison at all", async () => {
		await show({});
		expect(button(/^Revert$/)?.disabled).toBe(false);
	});

	it("is disabled while Undo last restore is running", async () => {
		await show({
			onCompare: async () => compareOk,
			onReadJournal: async () => journalEntry,
			onUndoRestore: () => new Promise(() => {}),
		});
		const undo = button(/Undo last restore/);
		expect(undo).toBeTruthy();
		await act(async () => undo?.click());
		expect(button(/^Revert$/)?.disabled).toBe(true);
	});
});
