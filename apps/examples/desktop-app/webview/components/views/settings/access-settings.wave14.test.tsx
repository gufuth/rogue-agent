// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ desktopClient: { invoke } }));

import { AccessSettings } from "./access-settings";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});
const settle = () =>
	act(async () => {
		for (let i = 0; i < 6; i += 1) await Promise.resolve();
	});
const sw = () => {
	const el = container.querySelector<HTMLElement>('[aria-label="Full access"]');
	expect(el, "the Full access switch").not.toBeNull();
	return el;
};
const isOn = (el: HTMLElement | null) => (el as HTMLInputElement | null)?.checked === true;

describe("wave 14, item 34: access settings never show Full access for an unknown mode", () => {
	it("while checking, the switch is not on and the screen says it is checking", async () => {
		invoke.mockImplementation(() => new Promise(() => {}));
		await act(async () => root.render(<AccessSettings />));
		expect(isOn(sw())).toBe(false);
		expect(container.textContent).toMatch(/checking/i);
	});
	it("after a failed read it says so, stays off, and Retry reads again", async () => {
		invoke.mockRejectedValueOnce(new Error("helper busy"));
		invoke.mockResolvedValue({ mode: "full", envOverride: false });
		await act(async () => root.render(<AccessSettings />));
		await settle();
		expect(isOn(sw())).toBe(false);
		expect(container.textContent).toMatch(/could not read/i);
		const retry = [...container.querySelectorAll("button")].find((b) => b.textContent === "Retry");
		expect(retry).toBeDefined();
		await act(async () => retry?.click());
		await settle();
		expect(isOn(sw())).toBe(true);
		expect(container.textContent).not.toMatch(/could not read/i);
	});
});
