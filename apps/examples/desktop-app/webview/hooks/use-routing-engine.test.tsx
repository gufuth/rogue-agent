// @vitest-environment jsdom
//
// Routing engine hook tests. MOCK-TRANSPORT: the chat session is replaced by a
// small stateful harness and the sidecar by a failing invoke, so this verifies
// the app-side wiring only (nothing here reaches OpenRouter).

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	vi,
} from "vitest";
import type { ChatSessionConfig, ChatSessionStatus } from "@/lib/chat-schema";
import { routingSettingsStore } from "@/lib/routing/settings-store";
import { DEFAULT_ROUTING_SETTINGS } from "@/lib/routing/types";
import { useRoutingEngine } from "./use-routing-engine";

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: {
		invoke: vi.fn(async () => Promise.reject(new Error("offline"))),
	},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const baseConfig: ChatSessionConfig = {
	executionTarget: "local",
	workspaceRoot: "C:\\work\\app",
	environmentId: "local",
	provider: "openrouter",
	model: "moonshotai/kimi-k2.5",
	mode: "act",
	apiKey: "",
	enableTools: true,
};

type SendMock = Mock<(prompt: string) => Promise<boolean>>;
type AbortMock = Mock<() => Promise<void>>;

type Probe = {
	engine: ReturnType<typeof useRoutingEngine>;
	config: ChatSessionConfig;
	sendPrompt: SendMock;
	abort: AbortMock;
	set: (next: {
		status?: ChatSessionStatus;
		error?: string | null;
		cost?: number;
		finishReason?: string | null;
		assistantReply?: boolean;
	}) => void;
};

let root: Root;
let host: HTMLDivElement;
let probe: Probe;

function Harness({
	sendPrompt,
	abort,
}: {
	sendPrompt: SendMock;
	abort: AbortMock;
}) {
	const [config, setConfig] = useState(baseConfig);
	const [status, setStatus] = useState<ChatSessionStatus>("running");
	const [error, setError] = useState<string | null>(null);
	const [cost, setCost] = useState(0);
	const [finishReason, setFinishReason] = useState<string | null>(null);
	const [assistantReply, setAssistantReply] = useState(false);
	const engine = useRoutingEngine({
		sessionId: "sess-1",
		status,
		error,
		lastFinishReason: finishReason,
		messages: [
			{
				id: "u1",
				sessionId: "sess-1",
				role: "user",
				content: "Add a retry button",
				createdAt: 1,
			},
			...(assistantReply
				? [
						{
							id: "a1",
							sessionId: "sess-1",
							role: "assistant" as const,
							content: "I can't help with that.",
							createdAt: 2,
						},
					]
				: []),
		],
		config,
		totalCostUsd: cost,
		setConfig,
		sendPrompt,
		abort,
	});
	probe = {
		engine,
		config,
		sendPrompt,
		abort,
		set: (next) => {
			if (next.status !== undefined) setStatus(next.status);
			if (next.error !== undefined) setError(next.error);
			if (next.cost !== undefined) setCost(next.cost);
			if (next.finishReason !== undefined) setFinishReason(next.finishReason);
			if (next.assistantReply !== undefined)
				setAssistantReply(next.assistantReply);
		},
	};
	return null;
}

async function mount() {
	const sendPrompt: SendMock = vi.fn(async (_prompt: string) => true);
	const abort: AbortMock = vi.fn(async () => undefined);
	await act(async () => {
		root.render(<Harness abort={abort} sendPrompt={sendPrompt} />);
	});
	return { sendPrompt, abort };
}

beforeEach(() => {
	window.localStorage.clear();
	routingSettingsStore.set({ ...DEFAULT_ROUTING_SETTINGS });
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	vi.useRealTimers();
});

describe("routing engine hook", () => {
	it("a provider failure shows a banner with candidates and does not switch models", async () => {
		const { sendPrompt } = await mount();
		await act(async () => {
			probe.set({ status: "failed", error: "Provider returned error" });
		});
		expect(probe.engine.banner?.kind).toBe("failure");
		expect(probe.config.model).toBe("moonshotai/kimi-k2.5");
		expect(sendPrompt).not.toHaveBeenCalled();
	});

	it("a failure banner is cleared when the next run starts", async () => {
		await mount();
		await act(async () => {
			probe.set({ status: "failed", error: "Provider returned error" });
		});
		expect(probe.engine.banner?.kind).toBe("failure");
		await act(async () => {
			probe.set({ status: "running", error: null });
		});
		expect(probe.engine.banner).toBeNull();
	});

	it("the network banner does not promise a retry that is off", async () => {
		await mount();
		await act(async () => {
			probe.set({
				status: "failed",
				error:
					"TypeError: The socket connection was closed unexpectedly (ECONNRESET)",
			});
		});
		const headline = probe.engine.banner?.headline ?? "";
		expect(headline).not.toMatch(/One more attempt/);
		expect(headline).toMatch(/Nothing retries on its own/);
		expect(probe.engine.banner?.retry).not.toBeNull();
	});

	it("manual takeover changes the model, then sends the handoff once on the same session", async () => {
		const { sendPrompt } = await mount();
		await act(async () => {
			probe.set({ status: "idle" });
		});
		await act(async () => {
			await probe.engine.takeOver("qwen-coder");
		});
		expect(probe.config.model).toBe("qwen/qwen3-coder");
		expect(sendPrompt).toHaveBeenCalledTimes(1);
		const prompt = String(sendPrompt.mock.calls[0]?.[0]);
		expect(prompt).toContain("Add a retry button");
		expect(prompt).toContain("C:\\work\\app");
		expect(
			probe.engine.events.some(
				(e) => e.type === "takeover" && e.initiator === "user",
			),
		).toBe(true);
	});

	it("after Stop, an automatic takeover is refused and nothing is sent", async () => {
		routingSettingsStore.set({
			...DEFAULT_ROUTING_SETTINGS,
			autoTakeover: true,
		});
		const { sendPrompt } = await mount();
		await act(async () => {
			probe.set({ status: "cancelled" });
		});
		await act(async () => {
			await probe.engine.takeOver("qwen-coder", "poor_progress", "auto");
		});
		expect(probe.config.model).toBe("moonshotai/kimi-k2.5");
		expect(sendPrompt).not.toHaveBeenCalled();
		expect(probe.engine.events.map((e) => e.type)).toEqual(
			expect.arrayContaining(["cancelled", "takeover-blocked"]),
		);
	});

	it("insufficient credit offers no retry and no model switch", async () => {
		await mount();
		await act(async () => {
			probe.set({ status: "failed", error: "402 Insufficient credits" });
		});
		expect(probe.engine.banner?.retry).toBeNull();
		expect(probe.engine.banner?.candidates).toEqual([]);
		expect(probe.engine.banner?.headline).toMatch(/out of credit/);
	});

	it("stops the run when estimated spend reaches the daily cap and blocks new sends", async () => {
		const { abort } = await mount();
		expect(probe.engine.settings.dailySpendLimitUsd).toBe(20);
		await act(async () => {
			probe.set({ cost: 20.5 });
		});
		expect(abort).toHaveBeenCalled();
		expect(probe.engine.banner?.kind).toBe("spend");
		expect(probe.engine.spendBlocked).toBe(true);
		expect(probe.engine.spend?.todayUsd).toBeCloseTo(20.5);
	});

	it("logs the initial model as the application default, by the system", async () => {
		await mount();
		const routed = probe.engine.events.find((e) => e.type === "session-routed");
		expect(routed).toMatchObject({
			reason: "app_default",
			initiator: "system",
			next: { modelId: "moonshotai/kimi-k2.5" },
		});
	});

	it("a manual picker switch creates a user_selected event with previous and next", async () => {
		await mount();
		await act(async () => {
			probe.engine.noteUserModelSelection("openrouter", "qwen/qwen3-coder");
		});
		const switched = probe.engine.events.find(
			(e) => e.type === "model-switched",
		);
		expect(switched).toMatchObject({
			reason: "user_selected",
			initiator: "user",
			previous: { modelId: "moonshotai/kimi-k2.5" },
			next: { modelId: "qwen/qwen3-coder", profileId: "qwen-coder" },
		});
		expect(switched?.requestId).toMatch(/^req_/);
		expect(Number.isNaN(Date.parse(switched?.at ?? ""))).toBe(false);
	});

	it("picking the model already in use records nothing", async () => {
		await mount();
		await act(async () => {
			probe.engine.noteUserModelSelection("openrouter", "moonshotai/kimi-k2.5");
		});
		expect(probe.engine.events.some((e) => e.type === "model-switched")).toBe(
			false,
		);
	});

	it("a mistake-limit finish offers Qwen first and does not switch by itself", async () => {
		const { sendPrompt } = await mount();
		await act(async () => {
			probe.set({ status: "completed", finishReason: "mistake_limit" });
		});
		expect(probe.engine.banner?.kind).toBe("stall");
		expect(probe.engine.banner?.candidates.map((c) => c.profileId)).toEqual([
			"qwen-coder",
			"deepseek-reasoning",
		]);
		expect(probe.config.model).toBe("moonshotai/kimi-k2.5");
		expect(sendPrompt).not.toHaveBeenCalled();
	});

	it("Continue with another model hands the task to Qwen with an uncertainty note", async () => {
		const { sendPrompt } = await mount();
		await act(async () => {
			probe.set({ status: "completed", assistantReply: true });
		});
		expect(probe.engine.canContinueElsewhere).toBe(true);
		await act(async () => {
			await probe.engine.continueWithAnotherModel();
		});
		expect(probe.config.model).toBe("qwen/qwen3-coder");
		expect(sendPrompt).toHaveBeenCalledTimes(1);
		expect(probe.engine.banner?.headline).toMatch(/cannot tell/);
		expect(
			probe.engine.events.some(
				(e) =>
					e.type === "takeover" &&
					e.reason === "model_declined" &&
					e.initiator === "user",
			),
		).toBe(true);
	});

	it("the takeover button is hidden while a turn is running", async () => {
		await mount();
		await act(async () => {
			probe.set({ status: "running", assistantReply: true });
		});
		expect(probe.engine.canContinueElsewhere).toBe(false);
	});

	it("puts provider preferences into the session config, and only for OpenRouter", async () => {
		await mount();
		await act(async () => {
			routingSettingsStore.set({
				...DEFAULT_ROUTING_SETTINGS,
				provider: {
					...DEFAULT_ROUTING_SETTINGS.provider,
					dataCollection: "deny",
				},
			});
		});
		expect(probe.config.providerConfig).toEqual({
			openRouterRouting: { allowFallbacks: true, dataCollection: "deny" },
		});
		expect(JSON.stringify(probe.config)).not.toMatch(/sk-/);
	});
});
