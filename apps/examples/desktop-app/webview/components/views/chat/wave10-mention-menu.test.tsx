// @vitest-environment jsdom
//
// Wave 10, item 10: the @file menu uses its cache before the same-request
// guard, and clears that guard when a request is cancelled or fails.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceProvider } from "@/contexts/workspace-context";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: {
		invoke: invokeMock,
		subscribe: vi.fn(() => () => undefined),
		getTransportState: vi.fn(() => "connected"),
		subscribeTransportState: vi.fn(() => () => undefined),
	},
}));
vi.mock("@/lib/provider-model-catalog", () => ({
	loadProviderModelCatalog: vi.fn().mockResolvedValue({
		providers: [],
		enabledProviderIds: ["cline"],
		providerModels: { cline: ["test-model"] },
		providerReasoningModels: { cline: [] },
		voiceInput: null,
	}),
	loadProviderModels: vi.fn().mockResolvedValue([]),
	subscribeToProviderCatalogInvalidation: vi.fn(() => vi.fn()),
	subscribeToProviderModels: vi.fn(() => vi.fn()),
	VOICE_INPUT_SETTINGS_CHANGED_EVENT: "test-voice",
}));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

import { ChatInputBar } from "./chat-input-bar";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	if (typeof window.localStorage.clear !== "function") {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: window.sessionStorage,
		});
	}
	invokeMock.mockReset();
	HTMLElement.prototype.scrollIntoView = vi.fn();
	HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
	HTMLElement.prototype.setPointerCapture = vi.fn();
	HTMLElement.prototype.releasePointerCapture = vi.fn();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

const workspaceValue = {
	workspaceRoot: "/workspace/cline",
	workspaces: ["/workspace/cline"],
	listWorkspaces: vi.fn(async () => ["/workspace/cline"]),
	refreshWorkspaces: vi.fn(async () => undefined),
	switchWorkspace: vi.fn(async () => true),
	pickWorkspaceDirectory: vi.fn(async () => null),
	selectChat: vi.fn(async () => true),
};

function renderBar(value: string) {
	act(() => {
		root.render(
			<WorkspaceProvider value={workspaceValue}>
				<ChatInputBar
					attachments={[]}
					environmentId="local"
					gitBranch="main"
					mode="act"
					model="test-model"
					onAbort={vi.fn()}
					onAttachFiles={vi.fn()}
					onEditPromptInQueue={vi.fn()}
					onListGitBranches={vi.fn(async () => ({ current: "main", branches: ["main"] }))}
					onModeToggle={vi.fn()}
					onModelChange={vi.fn()}
					onPromptInputChange={vi.fn()}
					onProviderChange={vi.fn()}
					onReasoningChange={vi.fn()}
					onRemoveAttachment={vi.fn()}
					onRemovePromptInQueue={vi.fn()}
					onSend={vi.fn()}
					onSteerPromptInQueue={vi.fn()}
					onSwitchGitBranch={vi.fn(async () => true)}
					promptDraft={{ version: 1, value }}
					promptsInQueue={[]}
					provider="cline"
					reasoningEffort="low"
					status="idle"
					summary={{ toolCalls: 0, tokensIn: 0, tokensOut: 0 }}
					thinking
				/>
			</WorkspaceProvider>,
		);
	});
}

const wait = (ms: number) =>
	act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});

function moveCursor(position: number) {
	const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
	textarea.setSelectionRange(position, position);
	return act(async () => {
		textarea.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}

const searches = () =>
	invokeMock.mock.calls.filter(([cmd]) => cmd === "search_workspace_files");

describe("wave 10, item 10: @file menu cache and request guard", () => {
	it("shows cached results again when the same mention reopens", async () => {
		invokeMock.mockImplementation(async (cmd: string) =>
			cmd === "search_workspace_files" ? ["src/a.ts"] : [],
		);
		renderBar("@src");
		await wait(200);
		expect(container.textContent).toContain("src/a.ts");
		// Cursor leaves the mention (menu closes), then comes back to the same text.
		await moveCursor(0);
		expect(container.textContent).not.toContain("src/a.ts");
		await moveCursor(4);
		await wait(50);
		expect(container.textContent).toContain("src/a.ts");
		expect(container.textContent).not.toContain("No matching files");
	});

	it("searches again after a failed request instead of staying stuck", async () => {
		let calls = 0;
		invokeMock.mockImplementation(async (cmd: string) => {
			if (cmd !== "search_workspace_files") return [];
			calls += 1;
			if (calls === 1) throw new Error("index busy");
			return ["src/b.ts"];
		});
		renderBar("@src");
		await wait(200);
		expect(searches()).toHaveLength(1);
		await moveCursor(0);
		await moveCursor(4);
		await wait(250);
		expect(searches()).toHaveLength(2);
		expect(container.textContent).toContain("src/b.ts");
	});
});
