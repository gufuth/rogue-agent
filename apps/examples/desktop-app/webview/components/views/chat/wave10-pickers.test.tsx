// @vitest-environment jsdom
//
// Wave 10, items 9 and 10: the branch and workspace pickers say when a load
// fails (with Retry), and a rejected switch never leaves them busy.
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WelcomeWorkspaceControls } from "./welcome-workspace-controls";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const values = new Map<string, string>();
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: {
			getItem: (k: string) => values.get(k) ?? null,
			setItem: (k: string, v: string) => values.set(k, v),
			removeItem: (k: string) => values.delete(k),
			clear: () => values.clear(),
		},
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

function button(text: string): HTMLButtonElement {
	const match = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
		(b) => b.textContent?.includes(text),
	);
	expect(match, `button "${text}"`).toBeDefined();
	return match as HTMLButtonElement;
}
async function click(el: HTMLElement) {
	await act(async () => {
		el.click();
		for (let i = 0; i < 6; i += 1) await Promise.resolve();
	});
}

function render(overrides: Partial<ComponentProps<typeof WelcomeWorkspaceControls>>) {
	const props = {
		cloudEnabled: false,
		executionTarget: "local",
		repoUrl: "",
		cloudBranch: "",
		onCloudBranchChange: vi.fn(),
		signedIn: true,
		signingIn: false,
		onRepoUrlChange: vi.fn(),
		onListCloudRepositories: vi.fn(async () => ({
			connected: true,
			connectUrl: "",
			repositories: [],
		})),
		onListCloudBranches: vi.fn(async () => ({ branches: [] })),
		workspaceRoot: "/projects/cline",
		workspaces: ["/projects/cline", "/projects/other"],
		onRefreshWorkspaces: vi.fn(async () => undefined),
		onSwitchWorkspace: vi.fn(async () => true),
		onPickWorkspaceDirectory: vi.fn(async () => null),
		onSelectChat: vi.fn(async () => true),
		currentBranch: "main",
		onListGitBranches: vi.fn(async () => ({ current: "main", branches: ["main", "dev"] })),
		onSwitchGitBranch: vi.fn(async () => true),
		...overrides,
	} as unknown as ComponentProps<typeof WelcomeWorkspaceControls>;
	act(() => root.render(<WelcomeWorkspaceControls {...props} />));
	return props;
}

describe("wave 10, item 9: a failed branch list is an error, not an empty list", () => {
	it("shows the error and a Retry that loads the branches", async () => {
		const list = vi
			.fn()
			.mockRejectedValueOnce(new Error("git not reachable"))
			.mockResolvedValue({ current: "main", branches: ["main", "dev"] });
		render({ onListGitBranches: list });
		await click(button("main"));
		expect(container.textContent).not.toContain("No branches found");
		expect(container.textContent).toContain("Could not load branches");
		await click(button("Retry"));
		expect(container.textContent).toContain("dev");
		expect(container.textContent).not.toContain("Could not load branches");
	});
});

describe("wave 10, item 10: busy state resets when a switch fails", () => {
	it("branch switch that rejects does not freeze the list", async () => {
		const onSwitchGitBranch = vi
			.fn()
			.mockRejectedValueOnce(new Error("checkout failed"))
			.mockResolvedValue(true);
		render({ onSwitchGitBranch });
		await click(button("main"));
		const dev = button("dev");
		await click(dev);
		expect(button("dev").disabled).toBe(false);
		await click(button("dev"));
		expect(onSwitchGitBranch).toHaveBeenCalledTimes(2);
	});

	it("workspace switch that rejects does not freeze the list", async () => {
		const onSwitchWorkspace = vi
			.fn()
			.mockRejectedValueOnce(new Error("boom"))
			.mockResolvedValue(true);
		render({ onSwitchWorkspace });
		await click(button("cline"));
		await click(button("/projects/other"));
		await click(button("/projects/other"));
		expect(onSwitchWorkspace).toHaveBeenCalledTimes(2);
	});
});
