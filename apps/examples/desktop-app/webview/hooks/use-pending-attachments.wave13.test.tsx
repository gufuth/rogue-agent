// @vitest-environment jsdom
//
// Wave 13, item 22: attachments chosen for a thread survive moving to another
// thread or to the Sessions view and back, like the typed text does.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { usePendingAttachments } from "./use-pending-attachments";

let container: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof usePendingAttachments>;

function Pane({ store, threadId }: { store: Map<string, File[]>; threadId: string }) {
	current = usePendingAttachments(store, threadId);
	return null;
}

const file = (name: string) => new File(["x"], name, { type: "text/plain" });

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("wave 13, item 22: attachment drafts live above the chat pane", () => {
	it("keeps the chosen files when the pane is closed and opened again", async () => {
		const store = new Map<string, File[]>();
		await act(async () => root.render(<Pane key="t1" store={store} threadId="t1" />));
		await act(async () => current[1]([file("a.txt"), file("b.txt")]));
		expect(current[0]).toHaveLength(2);
		// Open another thread, then come back.
		await act(async () => root.render(<Pane key="t2" store={store} threadId="t2" />));
		expect(current[0]).toHaveLength(0);
		await act(async () => root.render(<Pane key="t1" store={store} threadId="t1" />));
		expect(current[0].map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
	});

	it("forgets the files once they are cleared (sent)", async () => {
		const store = new Map<string, File[]>();
		await act(async () => root.render(<Pane key="t1" store={store} threadId="t1" />));
		await act(async () => current[1]([file("a.txt")]));
		await act(async () => current[1]([]));
		expect(store.has("t1")).toBe(false);
	});

	it("still works with no store, as before", async () => {
		await act(async () => root.render(<Pane key="t1" store={undefined as never} threadId="t1" />));
		await act(async () => current[1]([file("a.txt")]));
		expect(current[0]).toHaveLength(1);
	});
});
