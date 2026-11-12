// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ROUTING_SETTINGS } from "@/lib/routing/types";

const { state } = vi.hoisted(() => ({
	state: { current: null as unknown, saved: [] as unknown[], listeners: new Set<() => void>() },
}));

vi.mock("@/lib/routing/settings-store", () => ({
	routingSettingsStore: {
		get: () => state.current,
		set: (next: unknown) => {
			state.current = next;
			state.saved.push(next);
			for (const l of state.listeners) l();
		},
		subscribe: (l: () => void) => {
			state.listeners.add(l);
			return () => state.listeners.delete(l);
		},
		serverSnapshot: () => state.current,
	},
}));
vi.mock("@/components/quality-picker", () => ({ QualityPicker: () => null }));
vi.mock("./spend-breakdown", () => ({ SpendBreakdown: () => null }));

import { RoutingSettingsContent } from "./routing-view";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	state.current = { ...DEFAULT_ROUTING_SETTINGS, dailySpendLimitUsd: 20 };
	state.saved = [];
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	await act(async () => root.render(<RoutingSettingsContent />));
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const field = () =>
	container.querySelector<HTMLInputElement>(
		'input[aria-label="Daily spending limit in US dollars"]',
	) as HTMLInputElement;

async function type(input: HTMLInputElement, value: string) {
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
const lastLimit = () =>
	(state.saved.at(-1) as { dailySpendLimitUsd?: number | null } | undefined)?.dailySpendLimitUsd;

describe("wave 14, item 25: the daily limit field keeps a draft and commits only valid numbers", () => {
	it("typing '$20' or '-20' does not remove the saved limit", async () => {
		await type(field(), "$20");
		await type(field(), "-20");
		expect(state.saved.filter((s) => (s as { dailySpendLimitUsd: unknown }).dailySpendLimitUsd === null)).toHaveLength(0);
		expect((state.current as { dailySpendLimitUsd: unknown }).dailySpendLimitUsd).toBe(20);
		expect(field().value).toBe("-20");
		expect(container.textContent).toMatch(/not a valid amount|Enter a number/i);
	});
	it("a valid number is saved, and emptying the field clears the limit on purpose", async () => {
		await type(field(), "35.5");
		expect(lastLimit()).toBe(35.5);
		await type(field(), "");
		expect(lastLimit()).toBeNull();
	});
	it("the draft goes back to the saved value on blur when it was invalid", async () => {
		await type(field(), "abc");
		await act(async () => {
			field().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});
		expect(field().value).toBe("20");
	});
});

describe("wave 14, item 31: routing text matches the real behaviour", () => {
	it("does not claim the app switches models when one 'refuses the job'", () => {
		expect(container.textContent).not.toMatch(/refuse/i);
	});
	it("says a model picked inside a chat belongs to that chat and new chats use the default", () => {
		expect(container.textContent).toMatch(/only that chat/i);
		expect(container.textContent).toMatch(/New chats start with this AI model/);
	});
});
