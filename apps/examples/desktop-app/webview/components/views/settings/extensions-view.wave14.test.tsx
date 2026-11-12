// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CustomizationSectionView,
	invalidateExtensionInventoryCache,
	setActiveExtensionsWorkspace,
} from "./extensions-view";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke },
	openExternalUrl: vi.fn(),
}));
vi.mock("@/lib/marketplace", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/marketplace")>()),
	fetchMarketplaceCatalog: vi.fn(async () => ({
		version: 1,
		counts: { total: 0, plugins: 0, skills: 0, mcps: 0 },
		tags: [],
		entries: [],
	})),
}));

const listCalls = () =>
	invoke.mock.calls.filter(([c]) => c === "list_user_instruction_configs").length;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	invalidateExtensionInventoryCache();
	invoke.mockReset();
	invoke.mockImplementation((command: string) => {
		if (command === "list_marketplace_installed_entries") return Promise.resolve({ installedKeys: [] });
		if (command === "list_user_instruction_configs") {
			return Promise.resolve({
				workspaceRoot: "/workspace",
				rules: [], workflows: [], skills: [], agents: [], plugins: [],
				tools: [{ id: "t1", name: "read_files", enabled: true, source: "builtin", toggleable: false }],
				hooks: [], mcp: { servers: [] }, warnings: [],
			});
		}
		return Promise.reject(new Error(`Unexpected command: ${command}`));
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	invalidateExtensionInventoryCache();
});

async function mountAndUnmount() {
	await act(async () => root.render(<CustomizationSectionView section="Rules" />));
	await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
	await act(async () => root.render(<div />));
}

describe("wave 14, item 26: the extensions cache belongs to one workspace", () => {
	it("reopening in the same workspace within a minute reuses the list", async () => {
		setActiveExtensionsWorkspace("C:/proj/a");
		await mountAndUnmount();
		await mountAndUnmount();
		expect(listCalls()).toBe(1);
	});
	it("switching workspace then reopening reads the new project, not the old cache", async () => {
		setActiveExtensionsWorkspace("C:/proj/a");
		await mountAndUnmount();
		setActiveExtensionsWorkspace("C:/proj/b");
		await mountAndUnmount();
		expect(listCalls()).toBe(2);
	});
});
