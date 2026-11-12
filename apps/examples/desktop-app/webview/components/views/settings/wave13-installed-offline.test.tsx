// @vitest-environment jsdom
//
// Wave 13, item 16: the installed Skills, Plugins and MCP views show what is
// on this computer without asking the network for the marketplace catalog.
// The catalog is fetched only when the person is browsing it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CustomizationSectionView,
	invalidateExtensionInventoryCache,
} from "./extensions-view";

const { fetchMarketplaceCatalog, invoke } = vi.hoisted(() => ({
	fetchMarketplaceCatalog: vi.fn(),
	invoke: vi.fn(),
}));

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke },
	openExternalUrl: vi.fn(),
}));

vi.mock("@/lib/marketplace", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/marketplace")>()),
	fetchMarketplaceCatalog,
}));

const PLUGIN = {
	id: "agent-plugin:/Users/test/.agents/plugins/example",
	name: "agent-plugins-example",
	path: "/Users/test/.agents/plugins/example",
	enabled: true,
	source: "agent-plugin",
	toggleable: true,
	agentPlugin: true,
	contributions: {
		inspectionStatus: "available",
		capabilities: ["skills"],
		tools: [],
		skills: ["example-skill"],
		rules: [],
		hooks: [],
		commands: [],
		mcpServers: [],
		providers: [],
	},
};
const SKILL = {
	name: "example-skill",
	description: "A skill contributed by an Agent Plugin.",
	instructions: "",
	path: "/Users/test/.agents/plugins/example/skills/example-skill/SKILL.md",
	agentPlugin: true,
	pluginName: "agent-plugins-example",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	invalidateExtensionInventoryCache();
	fetchMarketplaceCatalog.mockReset();
	invoke.mockReset();
	invoke.mockImplementation((command: string) => {
		if (command === "list_marketplace_installed_entries") {
			return Promise.resolve({ installedKeys: [] });
		}
		if (command === "list_user_instruction_configs") {
			return Promise.resolve({
				workspaceRoot: "/workspace",
				rules: [],
				workflows: [],
				skills: [SKILL],
				agents: [],
				plugins: [PLUGIN],
				tools: [],
				hooks: [],
				mcp: { servers: [] },
				warnings: [],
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

describe("wave 13, item 16: installed views do not need the catalog", () => {
	for (const [primitive, section, expected] of [
		["plugin", "Plugins", "agent-plugins-example"],
		["skill", "Skills", "example-skill"],
	] as const) {
		it(`asks for no catalog when opening installed ${section}`, async () => {
			fetchMarketplaceCatalog.mockResolvedValue({
				version: 1,
				counts: { total: 0, plugins: 0, skills: 0, mcps: 0 },
				tags: [],
				entries: [],
			});
			await act(async () => {
				root.render(
					<CustomizationSectionView
						catalogPrimitive={primitive}
						chrome="embedded"
						marketplaceVariant="installed"
						section={section}
					/>,
				);
			});
			await vi.waitFor(() => expect(container.innerHTML).toContain(expected));
			expect(fetchMarketplaceCatalog).not.toHaveBeenCalled();
			expect(invoke).not.toHaveBeenCalledWith(
				"list_marketplace_installed_entries",
				expect.anything(),
			);
		});

		it(`still lists installed ${section} when the catalog would fail`, async () => {
			fetchMarketplaceCatalog.mockRejectedValue(new Error("offline"));
			await act(async () => {
				root.render(
					<CustomizationSectionView
						catalogPrimitive={primitive}
						chrome="embedded"
						marketplaceVariant="installed"
						section={section}
					/>,
				);
			});
			await vi.waitFor(() => expect(container.innerHTML).toContain(expected));
			expect(container.textContent).not.toMatch(/offline/);
		});
	}

	it("item 20: an unknown installed status is not shown as not installed, and can be retried", async () => {
		let fail = true;
		fetchMarketplaceCatalog.mockResolvedValue({
			version: 1,
			counts: { total: 0, plugins: 0, skills: 0, mcps: 0 },
			tags: [],
			entries: [],
		});
		const base = invoke.getMockImplementation();
		invoke.mockImplementation((command: string, args?: unknown) => {
			if (command === "list_marketplace_installed_entries") {
				return fail
					? Promise.reject(new Error("scan failed"))
					: Promise.resolve({ installedKeys: [] });
			}
			return base?.(command, args);
		});
		await act(async () => {
			root.render(
				<CustomizationSectionView
					catalogPrimitive="plugin"
					chrome="embedded"
					marketplaceVariant="full"
					section="Plugins"
				/>,
			);
		});
		await vi.waitFor(() =>
			expect(container.textContent).toContain("could not check what is installed"),
		);
		fail = false;
		const retry = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "Retry",
		);
		expect(retry).toBeDefined();
		await act(async () => retry?.click());
		await vi.waitFor(() =>
			expect(container.textContent).not.toContain("could not check what is installed"),
		);
	});
});
