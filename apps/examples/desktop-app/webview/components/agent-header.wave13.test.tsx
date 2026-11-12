// @vitest-environment jsdom
//
// Wave 13, item 21: a rename that fails keeps the editor open with what was
// typed, and says so in plain words. It used to close and quietly show the old
// title again.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentHeader } from "@/components/agent-header";

let container: HTMLDivElement;
let root: Root;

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

function typeInto(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("AgentHeader rename failure (wave 13, item 21)", () => {
	it("keeps the editor open with the typed title, shows an error, and a retry can succeed", async () => {
		const rename = vi
			.fn<(title: string) => Promise<void>>()
			.mockRejectedValueOnce(new Error("disk is busy"))
			.mockResolvedValue(undefined);
		await act(async () => {
			root.render(
				<AgentHeader canEditTitle onRenameTitle={rename} status="completed" title="Old name" />,
			);
		});
		await act(async () => container.querySelector<HTMLButtonElement>('button[title="Old name"]')?.click());
		const input = container.querySelector<HTMLInputElement>("form input");
		expect(input).not.toBeNull();
		await act(async () => typeInto(input as HTMLInputElement, "New name"));
		await act(async () => {
			container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await act(async () => Promise.resolve());
		// Still editing, text kept, and the person is told.
		expect(container.querySelector<HTMLInputElement>("form input")?.value).toBe("New name");
		expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not rename");
		// Try again: it works and the editor closes.
		await act(async () => {
			container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await act(async () => Promise.resolve());
		expect(rename).toHaveBeenCalledTimes(2);
		expect(container.querySelector("form input")).toBeNull();
		expect(container.querySelector('[role="alert"]')).toBeNull();
	});
});
