// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	WebSearchSettings,
	type WebSearchSettingsView,
} from "./web-search-settings";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke },
	isTauriAvailable: vi.fn(() => false),
	openExternalUrl: vi.fn(),
}));

// Built at run time so no key-shaped literal sits in the source.
const fakeKey = ["test", "key", String(Date.now())].join("-");

const EMPTY: WebSearchSettingsView = {
	provider: null,
	searxngUrl: null,
	keySet: false,
	envOverrides: { provider: false, searxngUrl: false, key: false },
};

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

async function render(view: WebSearchSettingsView = EMPTY) {
	invoke.mockResolvedValueOnce(view);
	await act(async () => root.render(<WebSearchSettings />));
}

function radio(id: string) {
	return container.querySelector<HTMLInputElement>(`#web-search-${id}`);
}

async function type(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	await act(async () => {
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

async function click(el: Element | null | undefined) {
	await act(async () => (el as HTMLElement | null)?.click());
}

describe("WebSearchSettings", () => {
	it("defaults to the OpenRouter option and explains each choice in plain words", async () => {
		await render();
		expect(invoke).toHaveBeenCalledWith("get_web_search_settings");
		expect(radio("openrouter")?.checked).toBe(true);
		const text = container.textContent ?? "";
		expect(text).toContain("Free, no key");
		expect(text).toContain("Brave API key");
		expect(text).toContain("My own SearXNG");
		expect(text).not.toMatch(/cline/i);
		expect(container.querySelector("input[type=password]")).toBeNull();
	});

	it("gives every control an accessible name and a 32px target", async () => {
		await render({ ...EMPTY, keySet: true, provider: "brave-api" });
		const group = container.querySelector("fieldset");
		expect(group?.querySelector("legend")?.textContent).toBe(
			"Web search provider",
		);
		for (const id of ["openrouter", "duckduckgo", "brave-api", "searxng"]) {
			const label = container.querySelector<HTMLLabelElement>(
				`label[for="web-search-${id}"]`,
			);
			expect(label?.textContent?.length).toBeGreaterThan(5);
			expect(label?.className).toContain("min-h-8");
		}
		const key = container.querySelector<HTMLInputElement>("#web-search-key");
		expect(key?.type).toBe("password");
		expect(
			container.querySelector('label[for="web-search-key"]')?.textContent,
		).toBe("Brave API key");
		expect(key?.className).toContain("min-h-8");
		const buttons = [...container.querySelectorAll("button")];
		expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
			"Remove the saved Brave key",
			"Save web search settings",
		]);
		for (const b of buttons) expect(b.className).toContain("min-h-8");
	});

	it("shows the key box only for Brave and the address box only for SearXNG", async () => {
		await render();
		await click(radio("brave-api"));
		expect(container.querySelector("#web-search-key")).not.toBeNull();
		expect(container.querySelector("#web-search-url")).toBeNull();
		await click(radio("searxng"));
		expect(container.querySelector("#web-search-key")).toBeNull();
		expect(container.querySelector("#web-search-url")).not.toBeNull();
	});

	it("sends the typed key once, then clears the box and never shows it again", async () => {
		await render();
		await click(radio("brave-api"));
		const key = container.querySelector<HTMLInputElement>("#web-search-key");
		await type(key as HTMLInputElement, ` ${fakeKey} `);
		invoke.mockResolvedValueOnce({ ...EMPTY, provider: "brave-api", keySet: true });
		await click(container.querySelector('button[aria-label="Save web search settings"]'));
		expect(invoke).toHaveBeenLastCalledWith("set_web_search_settings", {
			provider: "brave-api",
			searxngUrl: null,
			braveApiKey: fakeKey,
		});
		const after = container.querySelector<HTMLInputElement>("#web-search-key");
		expect(after?.value).toBe("");
		expect(container.querySelector('[role="status"]')?.textContent).toBe(
			"Saved. The next search uses Brave Search with your key.",
		);
		expect(container.textContent).toContain("Key set: yes.");
		expect(container.innerHTML).not.toContain(fakeKey);
	});

	it("saves a SearXNG address and shows a refusal in plain words as an alert", async () => {
		await render();
		await click(radio("searxng"));
		await type(
			container.querySelector<HTMLInputElement>("#web-search-url") as HTMLInputElement,
			"http://localhost:8080",
		);
		invoke.mockRejectedValueOnce(new Error("The SearXNG address must start with http://."));
		await click(container.querySelector('button[aria-label="Save web search settings"]'));
		expect(invoke).toHaveBeenLastCalledWith("set_web_search_settings", {
			provider: "searxng",
			searxngUrl: "http://localhost:8080",
		});
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"must start with http://",
		);
	});

	it("removes a saved key on request and says so", async () => {
		await render({ ...EMPTY, provider: "brave-api", keySet: true });
		invoke.mockResolvedValueOnce({ ...EMPTY, provider: "duckduckgo" });
		await click(container.querySelector('button[aria-label="Remove the saved Brave key"]'));
		expect(invoke).toHaveBeenLastCalledWith("set_web_search_settings", {
			provider: "duckduckgo",
			searxngUrl: null,
			clearBraveKey: true,
		});
		expect(container.textContent).toContain("The saved Brave key was removed.");
		// Brave is no longer chosen, so the key box is gone and the free option is picked.
		expect(radio("duckduckgo")?.checked).toBe(true);
		expect(container.querySelector("#web-search-key")).toBeNull();
	});

	it("says when an environment variable is choosing the provider", async () => {
		await render({
			...EMPTY,
			envOverrides: { provider: true, searxngUrl: false, key: false },
		});
		expect(container.textContent).toContain("ROGUE_WEB_SEARCH_PROVIDER");
	});

	it("shows a plain error when the settings cannot be loaded", async () => {
		invoke.mockRejectedValueOnce(new Error("sidecar is not running"));
		await act(async () => root.render(<WebSearchSettings />));
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not load web search settings: sidecar is not running",
		);
	});
});
