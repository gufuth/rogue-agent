// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopClient } from "@/lib/desktop-client";
import { ProviderStatusPill } from "./provider-status-pill";

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: {
		checkLocalProviderHealth: vi.fn(),
		unloadLocalProvider: vi.fn(),
		startLocalProvider: vi.fn(),
		stopLocalProvider: vi.fn(),
	},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	vi.clearAllMocks();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	vi.mocked(desktopClient.checkLocalProviderHealth).mockResolvedValue({
		providerId: "lmstudio",
		baseUrl: "http://localhost:1234/v1",
		online: true,
		latencyMs: 12,
		models: [
			{
				id: "ternary-bonsai-2.5-27b",
				contextLength: 32768,
				loaded: true,
			},
		],
	});
	vi.mocked(desktopClient.unloadLocalProvider).mockResolvedValue({ ok: true });
	vi.mocked(desktopClient.startLocalProvider).mockResolvedValue({
		ok: true,
		online: true,
		providerId: "lmstudio",
		baseUrl: "http://localhost:1234/v1",
		latencyMs: 15,
		models: [{ id: "ternary-bonsai-2.5-27b", contextLength: 32768, loaded: true }],
	});
	vi.mocked(desktopClient.stopLocalProvider).mockResolvedValue({ ok: true });
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

describe("ProviderStatusPill", () => {
	it("renders Cloud label, stays idle while closed, and checks both local servers when opened", async () => {
		act(() => {
			root.render(
				<ProviderStatusPill
					modelId="deepseek/deepseek-v4.1-flash"
					onSelectProvider={vi.fn()}
					providerId="openrouter"
				/>,
			);
		});
		const pill = container.querySelector('[data-testid="provider-status-pill"]');
		expect(pill?.textContent).toContain("Cloud");
		expect(desktopClient.checkLocalProviderHealth).not.toHaveBeenCalled();

		await act(async () => {
			pill?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(desktopClient.checkLocalProviderHealth).toHaveBeenCalledWith({
			providerId: "lmstudio",
			baseUrl: "http://localhost:1234/v1",
		});
		expect(desktopClient.checkLocalProviderHealth).toHaveBeenCalledWith({
			providerId: "strata",
			baseUrl: "http://127.0.0.1:8080/v1",
		});
	});

	it("switches to LM Studio and automatically unloads VRAM when toggling away", async () => {
		const onSelectProvider = vi.fn();
		act(() => {
			root.render(
				<ProviderStatusPill
					modelId="deepseek/deepseek-v4.1-flash"
					onSelectProvider={onSelectProvider}
					providerId="openrouter"
				/>,
			);
		});

		const pill = container.querySelector('[data-testid="provider-status-pill"]');
		act(() => {
			pill?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		const lmBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Local Fast · LM Studio"),
		);
		expect(lmBtn).toBeTruthy();
		act(() => {
			lmBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onSelectProvider).toHaveBeenCalledWith(
			"lmstudio",
			"ternary-bonsai-2.5-27b",
		);

		await act(async () => {
			root.render(
				<ProviderStatusPill
					modelId="ternary-bonsai-2.5-27b"
					onSelectProvider={onSelectProvider}
					providerId="lmstudio"
				/>,
			);
		});
		const pill2 = container.querySelector('[data-testid="provider-status-pill"]');
		await act(async () => {
			pill2?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(desktopClient.checkLocalProviderHealth).toHaveBeenCalledWith({
			providerId: "lmstudio",
			baseUrl: "http://localhost:1234/v1",
		});

		const cloudBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Cloud · OpenRouter"),
		);
		act(() => {
			cloudBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(desktopClient.unloadLocalProvider).toHaveBeenCalledWith("lmstudio");
	});

	it("expands info markers with plain-English guidance and resolves live LM Studio IDs", async () => {
		const onSelectProvider = vi.fn();
		vi.mocked(desktopClient.checkLocalProviderHealth).mockResolvedValue({
			providerId: "lmstudio",
			baseUrl: "http://localhost:1234/v1",
			online: true,
			latencyMs: 9,
			models: [
				{
					id: "gemma-4-12b-it-qat",
					contextLength: 32768,
					loaded: true,
				},
			],
		});

		await act(async () => {
			root.render(
				<ProviderStatusPill
					modelId="gemma-4-12b-it-qat"
					onSelectProvider={onSelectProvider}
					providerId="lmstudio"
				/>,
			);
		});

		const pill = container.querySelector('[data-testid="provider-status-pill"]');
		await act(async () => {
			pill?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});

		const infoBtn = document.body.querySelector(
			'[data-testid="model-info-toggle-gemma-4-12b"]',
		);
		expect(infoBtn).toBeTruthy();
		act(() => {
			infoBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		const infoCard = document.body.querySelector(
			'[data-testid="model-info-card-gemma-4-12b"]',
		);
		expect(infoCard?.textContent).toContain("Good for:");
		expect(infoCard?.textContent).toContain("Skip for:");

		const popover = document.body.querySelector(
			'[data-testid="provider-switcher-popover"]',
		);
		const gemmaBtn = Array.from(popover?.querySelectorAll("button") ?? []).find(
			(btn) => btn.textContent?.includes("Gemma 4 12B Unified"),
		);
		act(() => {
			gemmaBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onSelectProvider).toHaveBeenCalledWith(
			"lmstudio",
			"gemma-4-12b-it-qat",
		);
	});

	it("renders the friendly model display name in composer variant", () => {
		act(() => {
			root.render(
				<ProviderStatusPill
					modelId="deepseek/deepseek-v4.1-flash"
					onSelectProvider={vi.fn()}
					providerId="openrouter"
					variant="composer"
				/>,
			);
		});
		const pill = container.querySelector('[data-testid="provider-status-pill"]');
		expect(pill?.textContent).toContain("Cloud");
		expect(pill?.textContent).toContain("DeepSeek V4.1 Flash");
		expect(pill?.textContent).not.toContain("deepseek-v4.1-flash");
	});

	it("starts offline local servers with 1 click, auto-starts on model pick, and stops Strata when switching away", async () => {
		vi.mocked(desktopClient.checkLocalProviderHealth).mockResolvedValue({
			providerId: "lmstudio",
			baseUrl: "http://localhost:1234/v1",
			online: false,
			models: [],
		});
		const onSelectProvider = vi.fn();
		await act(async () => {
			root.render(
				<ProviderStatusPill
					modelId="deepseek/deepseek-v4.1-flash"
					onSelectProvider={onSelectProvider}
					providerId="openrouter"
				/>,
			);
		});

		const pill = container.querySelector('[data-testid="provider-status-pill"]');
		await act(async () => {
			pill?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});

		const startLmBtn = document.body.querySelector(
			'[data-testid="start-lmstudio-button"]',
		);
		expect(startLmBtn).toBeTruthy();
		await act(async () => {
			startLmBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(desktopClient.startLocalProvider).toHaveBeenCalledWith("lmstudio");

		vi.mocked(desktopClient.startLocalProvider).mockClear();
		const onLocalContextWindow = vi.fn();
		await act(async () => {
			root.render(
				<ProviderStatusPill
					modelId="deepseek/deepseek-v4.1-flash"
					onLocalContextWindow={onLocalContextWindow}
					onSelectProvider={onSelectProvider}
					providerId="openrouter"
				/>,
			);
		});
		const strataCardBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Local Heavy · Strata"),
		);
		await act(async () => {
			strataCardBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(desktopClient.startLocalProvider).toHaveBeenCalledWith("strata");
		expect(onLocalContextWindow).toHaveBeenCalledWith(32768);

		await act(async () => {
			root.render(
				<ProviderStatusPill
					modelId="qwen3.8-flash-next-iq2_xs"
					onSelectProvider={onSelectProvider}
					providerId="strata"
				/>,
			);
		});
		const pill2 = container.querySelector('[data-testid="provider-status-pill"]');
		await act(async () => {
			pill2?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		const cloudBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("Cloud · OpenRouter"),
		);
		await act(async () => {
			cloudBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(desktopClient.stopLocalProvider).toHaveBeenCalledWith("strata");
	});

	it("renders Copy handoff button on active local provider when messages exist", async () => {
		const onCopyHandoffBrief = vi.fn();
		await act(async () => {
			root.render(
				<ProviderStatusPill
					canCopyHandoffBrief
					modelId="google/gemma-4-12b-it"
					onCopyHandoffBrief={onCopyHandoffBrief}
					onSelectProvider={vi.fn()}
					providerId="lmstudio"
				/>,
			);
		});
		const pill = container.querySelector('[data-testid="provider-status-pill"]');
		await act(async () => {
			pill?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		const btn = document.body.querySelector(
			'[data-testid="copy-handoff-brief-button"]',
		) as HTMLButtonElement | null;
		expect(btn).toBeTruthy();
		await act(async () => {
			btn?.click();
		});
		expect(onCopyHandoffBrief).toHaveBeenCalledTimes(1);
	});
});
