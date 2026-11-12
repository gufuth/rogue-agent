// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ marketplace: vi.fn(), invoke: vi.fn() }));
vi.mock("@/lib/composio", () => ({
	fetchComposioToolkitCatalog: vi.fn(async () => ({ toolkits: [] })),
	fetchComposioStatus: async () => ({ configured: false }),
}));
vi.mock("@/lib/use-composio-connections", () => ({
	useComposioConnections: () => ({
		configured: false,
		status: { integrations: [] },
		statusBySlug: new Map(),
		connect: vi.fn(),
	}),
}));
vi.mock("@/lib/marketplace", () => ({ fetchMarketplaceCatalog: mocks.marketplace }));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: mocks.invoke, subscribe: () => () => {} },
	openExternalUrl: vi.fn(),
}));

import { MarketplaceExplorerView } from "./marketplace-explorer-view";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
	mocks.marketplace.mockReset();
	mocks.marketplace.mockResolvedValue({
		version: 1,
		counts: { total: 1, plugins: 0, skills: 1, mcps: 0 },
		tags: [],
		entries: [
			{ id: "alpha", type: "skill", name: "Alpha skill", tagline: "Does alpha", description: "d", tags: [], install: { command: "x", args: [] } },
		],
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});
async function flush() {
	await act(async () => {
		for (let i = 0; i < 8; i += 1) await Promise.resolve();
	});
}
const btn = (text: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

describe("wave 14, item 28: a failed installed check does not turn into 'not installed'", () => {
	it("keeps Install off, says why, and Retry brings it back when the check works", async () => {
		let fail = true;
		mocks.invoke.mockImplementation(async (cmd: string) => {
			if (cmd === "list_marketplace_installed_entries") {
				if (fail) throw new Error("helper busy");
				return { installedKeys: [] };
			}
			return {};
		});
		await act(async () => root.render(<MarketplaceExplorerView />));
		await flush();
		await act(async () =>
			([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Alpha skill")) as HTMLButtonElement | undefined)?.click(),
		);
		await flush();
		expect(btn("Install")).toBeUndefined();
		expect(document.body.textContent).toMatch(/could not check what is installed/i);
		const retry = btn("Retry");
		expect(retry).toBeDefined();
		fail = false;
		await act(async () => retry?.click());
		await flush();
		expect(btn("Install")?.disabled).toBe(false);
		expect(document.body.textContent).not.toMatch(/could not check what is installed/i);
	});
});
