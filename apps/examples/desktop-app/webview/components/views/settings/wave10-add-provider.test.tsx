// @vitest-environment jsdom
//
// Wave 10, item 10: custom header rows keep their identity while typed in and
// reject duplicate names; adding a provider refreshes the settings list.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke },
	isTauriAvailable: vi.fn(() => false),
	openExternalUrl: vi.fn(),
}));

import { AddProviderContent } from "./add-provider";
import { SettingsView } from "./settings-view";

let container: HTMLDivElement;
let root: Root;

class ResizeObserverStub {
	disconnect() {}
	observe() {}
	unobserve() {}
}

beforeEach(() => {
	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: ResizeObserverStub,
	});
	if (typeof window.localStorage.clear !== "function") {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: window.sessionStorage,
		});
	}
	HTMLElement.prototype.scrollIntoView = vi.fn();
	HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
	HTMLElement.prototype.setPointerCapture = vi.fn();
	HTMLElement.prototype.releasePointerCapture = vi.fn();
	invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

function setValue(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	return act(async () => {
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
const byText = (text: string) =>
	[...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
		b.textContent?.includes(text),
	);
const byPlaceholder = (p: string) =>
	[...document.querySelectorAll<HTMLInputElement>("input")].filter(
		(i) => i.placeholder === p,
	);
const click = (el: HTMLElement | undefined) =>
	act(async () => {
		el?.click();
		await Promise.resolve();
	});

async function fillRequired(onSave: ReturnType<typeof vi.fn>) {
	await act(async () =>
		root.render(
			<AddProviderContent
				existingProviderIds={[]}
				onBack={() => undefined}
				onSave={onSave}
				variant="dialog"
			/>,
		),
	);
	await setValue(byPlaceholder("my-provider")[0], "mine");
	await setValue(byPlaceholder("My Provider")[0], "Mine");
	await setValue(byPlaceholder("https://api.example.com/v1")[0], "https://x.test/v1");
	await setValue(byPlaceholder("https://api.example.com/v1/models")[0], "https://x.test/v1/models");
	await click(byText("Advanced Settings"));
}

describe("wave 10, item 10: custom header rows", () => {
	it("two new rows can coexist and a row keeps its input while its name is typed", async () => {
		await fillRequired(vi.fn());
		await click(byText("Add Header"));
		await click(byText("Add Header"));
		expect(byPlaceholder("Header name")).toHaveLength(2);
		const first = byPlaceholder("Header name")[0];
		await setValue(first, "X-One");
		// The same DOM input survives typing, so focus is not lost mid-name.
		expect(byPlaceholder("Header name")[0]).toBe(first);
		expect(first.value).toBe("X-One");
	});

	it("rejects a duplicate header name and blocks saving", async () => {
		const onSave = vi.fn(async () => undefined);
		await fillRequired(onSave);
		await click(byText("Add Header"));
		await click(byText("Add Header"));
		await setValue(byPlaceholder("Header name")[0], "X-Key");
		await setValue(byPlaceholder("Header name")[1], "x-key");
		expect(document.body.textContent).toContain("Header names must be different");
		await click(byText("Add Provider"));
		expect(onSave).not.toHaveBeenCalled();
	});
});

describe("wave 10, item 10: add-provider refreshes the settings list", () => {
	it("the provider just added shows without waiting for the cache to expire", async () => {
		const provider = (id: string) => ({
			id,
			name: id,
			enabled: true,
			apiKey: "",
			baseUrl: "https://x.test",
			defaultModelId: "m",
			models: 1,
			configured: false,
			source: "custom",
		});
		let added = false;
		invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "list_provider_catalog") {
				return { providers: added ? [provider("brand-new")] : [] };
			}
			if (cmd === "add_provider") {
				added = true;
				return undefined;
			}
			return { models: [] };
		});
		await act(async () =>
			root.render(
				<SettingsView
					onExportDiagnostics={() => undefined}
					onNavigateSection={() => undefined}
					section="Providers"
				/>,
			),
		);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 20));
		});
		await click(byText("Add provider"));
		await setValue(byPlaceholder("my-provider")[0], "brand-new");
		await setValue(byPlaceholder("My Provider")[0], "Brand New");
		await setValue(byPlaceholder("https://api.example.com/v1")[0], "https://x.test/v1");
		await setValue(byPlaceholder("https://api.example.com/v1/models")[0], "https://x.test/v1/models");
		await click(byText("Add Provider"));
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50));
		});
		const listCalls = invoke.mock.calls.filter(([c]) => c === "list_provider_catalog");
		expect(listCalls.length).toBeGreaterThanOrEqual(2);
	});
});
