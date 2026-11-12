// @vitest-environment jsdom

import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkIn } from "@/lib/work-in-selection";
import { WelcomeWorkspaceControls } from "./welcome-workspace-controls";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const values = new Map<string, string>();
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
			removeItem: (key: string) => values.delete(key),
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
	vi.unstubAllGlobals();
});

function button(text: string): HTMLButtonElement {
	const match = [
		...container.querySelectorAll<HTMLButtonElement>("button"),
	].find((candidate) => candidate.textContent?.includes(text));
	expect(match).toBeDefined();
	return match as HTMLButtonElement;
}

async function click(target: HTMLElement) {
	await act(async () => {
		target.click();
		await Promise.resolve();
	});
}

function mockIntersectionObserver() {
	const observer: {
		callback?: (entries: IntersectionObserverEntry[]) => void;
	} = {};
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			constructor(listener: (entries: IntersectionObserverEntry[]) => void) {
				observer.callback = listener;
			}
			observe() {}
			disconnect() {}
		},
	);
	return observer;
}

function renderControls(
	overrides: Partial<ComponentProps<typeof WelcomeWorkspaceControls>> = {},
) {
	const props: ComponentProps<typeof WelcomeWorkspaceControls> = {
		cloudEnabled: true,
		executionTarget: "local",
		repoUrl: "",
		cloudBranch: "",
		onCloudBranchChange: vi.fn(),
		signedIn: true,
		signingIn: false,
		onRepoUrlChange: vi.fn(),
		onListCloudRepositories: vi.fn(async () => ({
			connected: true,
			connectUrl: "https://app.example/dashboard/integrations",
			repositories: [
				{
					id: 42,
					name: "cline",
					fullName: "cline/cline",
					url: "https://github.com/cline/cline",
					defaultBranch: "main",
				},
			],
		})),
		onListCloudBranches: vi.fn(async () => ({
			available: true,
			branches: ["main", "feature/cloud"],
		})),
		onOpenExternalUrl: vi.fn(async () => undefined),
		onSignIn: vi.fn(),
		workspaceRoot: "/projects/cline",
		workspaces: ["/projects/cline"],
		onRefreshWorkspaces: vi.fn(async () => undefined),
		onSwitchWorkspace: vi.fn(async () => true),
		onPickWorkspaceDirectory: vi.fn(async () => null),
		onSelectChat: vi.fn(async () => true),
		currentBranch: "main",
		onListGitBranches: vi.fn(async () => ({
			current: "main",
			branches: ["main"],
		})),
		onSwitchGitBranch: vi.fn(async () => true),
		...overrides,
	};
	act(() => root.render(<WelcomeWorkspaceControls {...props} />));
	return props;
}

describe("wave 14, item 35: the branch picker explains a refused switch", () => {
	it("shows a visible message when the switch resolves false, and keeps the menu open", async () => {
		const onSwitchGitBranch = vi.fn(async () => false);
		renderControls({
			cloudEnabled: false,
			currentBranch: "main",
			onListGitBranches: vi.fn(async () => ({ current: "main", branches: ["main", "feature/x"] })),
			onSwitchGitBranch,
			workspaceRoot: "/home/beatrix/recipes",
			workspaces: ["/home/beatrix/recipes"],
		});
		await act(async () => {
			await Promise.resolve();
		});
		await click(button("main"));
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		await click(button("feature/x"));
		await act(async () => {
			await Promise.resolve();
		});
		expect(onSwitchGitBranch).toHaveBeenCalledWith("feature/x");
		expect(container.textContent).toMatch(/did not switch to "feature\/x"/i);
		expect(container.querySelector('[role="alert"]')).not.toBeNull();
	});
});
