// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_LIVE_TURN_TELEMETRY } from "@/hooks/use-chat-session";
import type { ChatMessage } from "@/lib/chat-schema";
import { PinnedStatusStrip } from "./pinned-status-strip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const userMsg: ChatMessage = {
	id: "u1",
	sessionId: "s1",
	role: "user",
	content: "Fix the bug",
	createdAt: Date.now() - 5_000,
};

describe("PinnedStatusStrip", () => {
	it("stays hidden when idle", () => {
		act(() => {
			root.render(
				<PinnedStatusStrip
					messages={[userMsg]}
					modelId="ternary-bonsai-2.5-27b"
					pendingApprovals={0}
					pendingQuestions={0}
					providerId="lmstudio"
					status="idle"
					telemetry={INITIAL_LIVE_TURN_TELEMETRY}
				/>,
			);
		});
		expect(container.querySelector('[data-testid="pinned-status-strip"]')).toBeNull();
	});

	it("renders thinking counter, determinate MCP hairline, and Zed context ring", () => {
		const now = Date.now();
		act(() => {
			root.render(
				<PinnedStatusStrip
					contextUsed={24_000}
					contextWindow={32_768}
					messages={[userMsg]}
					modelId="ternary-bonsai-2.5-27b"
					pendingApprovals={0}
					pendingQuestions={0}
					providerId="lmstudio"
					status="running"
					telemetry={{
						...INITIAL_LIVE_TURN_TELEMETRY,
						phase: "thinking",
						turnStartedAt: now - 10_000,
						lastEventAt: now - 1_000,
						reasoningChars: 1_200,
						reasoningTokens: 300,
						mcpProgress: { progress: 3, total: 5, message: "Indexing repo" },
					}}
				/>,
			);
		});
		expect(container.querySelector('[data-testid="pinned-phase-label"]')?.textContent).toContain(
			"Thinking privately",
		);
		expect(
			container.querySelector('[data-testid="pinned-hairline"]')?.getAttribute("data-hairline-mode"),
		).toBe("determinate");
		expect(
			container.querySelector('[data-testid="pinned-context-ring"]')?.getAttribute("data-tone"),
		).toBe("amber");
	});

	it("shows Amber GPU spillover row with Switch to Cloud and opens Telemetry Popover", async () => {
		const now = Date.now();
		const onSwitchToCloud = vi.fn();
		act(() => {
			root.render(
				<PinnedStatusStrip
					contextUsed={8_000}
					contextWindow={32_768}
					gpuBaselineSharedMb={300}
					gpuSnapshot={{
						available: true,
						dedicated_used_mb: 11_500,
						dedicated_budget_mb: 12_000,
						shared_used_mb: 1_200,
						shared_budget_mb: 32_000,
						adapter_name: "RTX 4070 SUPER",
					}}
					messages={[userMsg]}
					modelId="ternary-bonsai-2.5-27b"
					onSwitchToCloud={onSwitchToCloud}
					pendingApprovals={0}
					pendingQuestions={0}
					providerId="lmstudio"
					status="running"
					telemetry={{
						...INITIAL_LIVE_TURN_TELEMETRY,
						phase: "streaming",
						turnStartedAt: now - 8_000,
						lastEventAt: now - 500,
						outputChars: 400,
						outputTokens: 100,
						rollingTps: 8.2,
					}}
				/>,
			);
		});
		const row = container.querySelector('[data-testid="pinned-escalation-row"]');
		expect(row?.textContent).toContain("spilling into system RAM");
		const switchBtn = container.querySelector(
			'[data-testid="pinned-switch-cloud-button"]',
		) as HTMLButtonElement | null;
		expect(switchBtn).toBeTruthy();
		act(() => {
			switchBtn?.click();
		});
		expect(onSwitchToCloud).toHaveBeenCalledTimes(1);

		const trigger = container.querySelector(
			'[data-testid="pinned-telemetry-trigger"]',
		) as HTMLButtonElement | null;
		await act(async () => {
			trigger?.click();
		});
		const popover = document.body.querySelector(
			'[data-testid="pinned-telemetry-popover"]',
		);
		expect(popover?.textContent).toContain("Live Telemetry");
		expect(popover?.textContent).toContain("8.2 tok/s");
	});
});
