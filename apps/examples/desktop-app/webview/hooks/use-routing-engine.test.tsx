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
import { RETRY_CONTINUATION_PROMPT } from "@/lib/routing/handoff";
import type { ProviderSignal } from "@/lib/routing/provider-signals";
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
	model: "deepseek/deepseek-v4.1-flash",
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
		/** Adds a second user message (e.g. the app's retry resend). */
		extraUser?: string | null;
		/** Adds a trailing role "error" row (the transcript failure message). */
		errorRow?: string | null;
		signals?: ProviderSignal[];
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
	const [extraUser, setExtraUser] = useState<string | null>(null);
	const [errorRow, setErrorRow] = useState<string | null>(null);
	const [signals, setSignals] = useState<ProviderSignal[]>([]);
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
			...(extraUser
				? [
						{
							id: "u2",
							sessionId: "sess-1",
							role: "user" as const,
							content: extraUser,
							createdAt: 3,
						},
					]
				: []),
			...(errorRow
				? [
						{
							id: "e1",
							sessionId: "sess-1",
							role: "error" as const,
							content: errorRow,
							createdAt: 4,
						},
					]
				: []),
		],
		providerSignals: signals,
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
			if (next.extraUser !== undefined) setExtraUser(next.extraUser);
			if (next.errorRow !== undefined) setErrorRow(next.errorRow);
			if (next.signals !== undefined) setSignals(next.signals);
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
		expect(probe.config.model).toBe("deepseek/deepseek-v4.1-flash");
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
		expect(headline).not.toMatch(/One more automatic attempt/);
		expect(headline).not.toMatch(/Nothing retries on its own/);
		expect(headline).toMatch(/Try again on the same model/);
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
		expect(probe.config.model).toBe("qwen/qwen3-coder-next");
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
		expect(probe.config.model).toBe("deepseek/deepseek-v4.1-flash");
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
			next: { modelId: "deepseek/deepseek-v4.1-flash" },
		});
	});

	it("a manual picker switch creates a user_selected event with previous and next", async () => {
		await mount();
		await act(async () => {
			probe.engine.noteUserModelSelection("openrouter", "qwen/qwen3-coder-next");
		});
		const switched = probe.engine.events.find(
			(e) => e.type === "model-switched",
		);
		expect(switched).toMatchObject({
			reason: "user_selected",
			initiator: "user",
			previous: { modelId: "deepseek/deepseek-v4.1-flash" },
			next: { modelId: "qwen/qwen3-coder-next", profileId: "qwen-coder" },
		});
		expect(switched?.requestId).toMatch(/^req_/);
		expect(Number.isNaN(Date.parse(switched?.at ?? ""))).toBe(false);
	});

	it("picking the model already in use records nothing", async () => {
		await mount();
		await act(async () => {
			probe.engine.noteUserModelSelection("openrouter", "deepseek/deepseek-v4.1-flash");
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
		]);
		expect(probe.config.model).toBe("deepseek/deepseek-v4.1-flash");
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
		expect(probe.config.model).toBe("qwen/qwen3-coder-next");
		expect(sendPrompt).toHaveBeenCalledTimes(1);
		expect(probe.engine.banner?.headline).toMatch(/because you asked/);
		// Bug 12: a neutral answer is not called a refusal anywhere.
		const handoff = String(sendPrompt.mock.calls[0]?.[0]);
		expect(handoff).not.toMatch(/declined|blocked/i);
		expect(
			probe.engine.events.some(
				(e) =>
					e.type === "takeover" &&
					e.reason === "manual" &&
					e.initiator === "user",
			),
		).toBe(true);
		expect(
			probe.engine.events.some((e) => e.reason === "model_declined"),
		).toBe(false);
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

describe("routing engine hook: LIVE_APP_TESTS_6 fixes", () => {
	const failedRetries = (id: number): ProviderSignal => ({
		id,
		sessionId: "sess-1",
		kind: "retries",
		attempts: 6,
		intervalsMs: [2000, 4000, 8000, 16000, 32000],
		outcome: "failed",
	});

	it("bug 4: a provider failure offers another model in the same banner as retry", async () => {
		routingSettingsStore.set({ ...DEFAULT_ROUTING_SETTINGS, autoTakeover: true });
		const { sendPrompt } = await mount();
		await act(async () => {
			probe.set({ status: "failed", error: "503 Service Unavailable" });
		});
		const banner = probe.engine.banner;
		expect(banner?.kind).toBe("failure");
		expect(banner?.retry).not.toBeNull();
		expect(banner?.candidates.map((c) => c.profileId)).toEqual([
			"qwen-coder",
		]);
		// Offered, never automatic, even with automatic takeover on.
		expect(probe.config.model).toBe("deepseek/deepseek-v4.1-flash");
		expect(sendPrompt).not.toHaveBeenCalled();
		expect(probe.engine.events.some((e) => e.type === "takeover")).toBe(false);
	});

	it("bug 5: SDK retries show in the routing log and the banner, attributed automatic", async () => {
		await mount();
		await act(async () => {
			probe.set({ signals: [failedRetries(1)] });
		});
		await act(async () => {
			probe.set({ status: "failed", error: "503 Service Unavailable" });
		});
		const retried = probe.engine.events.find(
			(e) => e.type === "provider-retried",
		);
		expect(retried).toMatchObject({ initiator: "auto" });
		expect(retried?.notice).toMatch(/sent 6 times/);
		expect(retried?.notice).toMatch(/2s, 4s, 8s, 16s and 32s apart/);
		const headline = probe.engine.banner?.headline ?? "";
		expect(headline).toMatch(/already sent 6 times/);
		expect(headline).not.toMatch(/Nothing retries on its own/);
	});

	it("bug 8 and 10: automatic retry is logged as auto, resends once, and never loops", async () => {
		vi.useFakeTimers();
		routingSettingsStore.set({
			...DEFAULT_ROUTING_SETTINGS,
			autoRetryTransient: true,
		});
		const { sendPrompt } = await mount();
		await act(async () => {
			probe.set({ status: "failed", error: "503 Service Unavailable" });
		});
		await act(async () => {
			vi.advanceTimersByTime(60_000);
		});
		expect(sendPrompt).toHaveBeenCalledTimes(1);
		expect(sendPrompt.mock.calls[0]?.[0]).toBe(RETRY_CONTINUATION_PROMPT);
		expect(
			probe.engine.events.find((e) => e.type === "retry-started")?.initiator,
		).toBe("auto");
		// The resend appears as a user message, runs, and fails again.
		await act(async () => {
			probe.set({ extraUser: RETRY_CONTINUATION_PROMPT, status: "running" });
		});
		await act(async () => {
			probe.set({ status: "failed", error: "503 Service Unavailable" });
		});
		await act(async () => {
			vi.advanceTimersByTime(60_000);
		});
		expect(sendPrompt).toHaveBeenCalledTimes(1);
		expect(probe.engine.banner?.headline).toMatch(/extra attempt also failed/);
	});

	it("bug 8: a retry from the button is logged as the user's", async () => {
		await mount();
		await act(async () => {
			probe.set({ status: "failed", error: "503 Service Unavailable" });
		});
		await act(async () => {
			// The banner passes its click event; that must not read as "auto".
			await probe.engine.retryNow({ type: "click" });
		});
		expect(
			probe.engine.events.find((e) => e.type === "retry-started")?.initiator,
		).toBe("user");
	});

	it("bug 10: the retry prompt forbids unrequested tool use", () => {
		expect(RETRY_CONTINUATION_PROMPT).toMatch(
			/Do not call any tool, read any file or run any command unless my last message asked for it/,
		);
		expect(RETRY_CONTINUATION_PROMPT).not.toMatch(/re-check the workspace/);
	});

	it("bug 11: a provider content filter is logged and shown distinctly", async () => {
		await mount();
		await act(async () => {
			probe.set({
				status: "completed",
				assistantReply: true,
				signals: [{ id: 1, sessionId: "sess-1", kind: "content_filter" }],
			});
		});
		expect(
			probe.engine.events.some((e) => e.type === "provider-filtered"),
		).toBe(true);
		expect(probe.engine.banner?.kind).toBe("declined");
		expect(probe.engine.banner?.headline).toMatch(/content filter/);
		expect(probe.engine.banner?.headline).toMatch(/not the model's/);
	});

	it("bug 13: the next run clears a continuing or decline banner so Continue comes back", async () => {
		await mount();
		await act(async () => {
			probe.set({ status: "completed", assistantReply: true });
		});
		await act(async () => {
			await probe.engine.continueWithAnotherModel();
		});
		expect(probe.engine.banner?.kind).toBe("info");
		await act(async () => {
			probe.set({ status: "running" });
		});
		expect(probe.engine.banner).toBeNull();
		await act(async () => {
			probe.set({ status: "completed" });
		});
		expect(probe.engine.canContinueElsewhere).toBe(true);
		expect(probe.engine.banner).toBeNull();
	});

	it("a failed run with an empty error field still gets its banner from the error row", async () => {
		await mount();
		await act(async () => {
			probe.set({
				status: "failed",
				errorRow: "The run failed: 503 Service Unavailable",
			});
		});
		expect(probe.engine.banner?.kind).toBe("failure");
	});

	it("bug 6: the OpenRouter routing 404 does not mark the model unavailable", async () => {
		await mount();
		await act(async () => {
			probe.set({
				status: "failed",
				error:
					"No endpoints found for moonshotai/kimi-k2.5. Every candidate endpoint was removed during routing: Filter by Fallback removed atlas-cloud",
			});
		});
		expect(
			probe.engine.events.some((e) => e.type === "model-unavailable"),
		).toBe(false);
		expect(
			probe.engine.events.find((e) => e.type === "error-classified")?.error
				?.kind,
		).toBe("provider_routing");
		expect(probe.engine.banner?.candidates.length).toBeGreaterThan(0);
	});
});
