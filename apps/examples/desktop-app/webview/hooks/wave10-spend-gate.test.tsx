// @vitest-environment jsdom
//
// Wave 10, item 3: one spend gate under every send path. The daily cap used to
// be checked only by the Send button. A retry, a hand-off to another model and
// a cap lowered mid-run all went around it.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { ChatSessionConfig, ChatSessionStatus } from "@/lib/chat-schema";
import { resetGuardedStorageMemoryForTests } from "@/lib/guarded-storage";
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

let root: Root;
let host: HTMLDivElement;
let engine: ReturnType<typeof useRoutingEngine>;
let setCost: (value: number) => void;
let setStatus: (value: ChatSessionStatus) => void;

function Harness({
	sendPrompt,
	abort,
	initial = "running",
}: {
	sendPrompt: SendMock;
	abort: AbortMock;
	initial?: ChatSessionStatus;
}) {
	const [config, setConfig] = useState(baseConfig);
	const [status, setStatusState] = useState<ChatSessionStatus>(initial);
	const [cost, setCostState] = useState(0);
	setCost = setCostState;
	setStatus = setStatusState;
	engine = useRoutingEngine({
		sessionId: "sess-1",
		status,
		error: null,
		messages: [
			{ id: "u1", sessionId: "sess-1", role: "user", content: "Add a retry button", createdAt: 1 },
		],
		config,
		totalCostUsd: cost,
		setConfig,
		sendPrompt,
		abort,
	});
	return null;
}

async function mount(initial: ChatSessionStatus = "running") {
	const sendPrompt: SendMock = vi.fn(async (_prompt: string) => true);
	const abort: AbortMock = vi.fn(async () => undefined);
	await act(async () => {
		root.render(<Harness abort={abort} initial={initial} sendPrompt={sendPrompt} />);
	});
	return { sendPrompt, abort };
}

beforeEach(() => {
	window.localStorage.clear();
	resetGuardedStorageMemoryForTests();
	routingSettingsStore.set({ ...DEFAULT_ROUTING_SETTINGS });
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

describe("wave 10, item 3: one spend gate under every send path", () => {
	it("a retry is refused once today's spend has reached the daily limit", async () => {
		const { sendPrompt } = await mount();
		await act(async () => setCost(20.5));
		await act(async () => setStatus("failed"));
		let sent = true;
		await act(async () => {
			sent = await engine.retryNow();
		});
		expect(sent).toBe(false);
		expect(sendPrompt).not.toHaveBeenCalled();
		expect(engine.banner?.headline ?? "").toMatch(/daily (spending )?limit/i);
	});

	it("a hand-off to another model does not send once the limit is reached", async () => {
		const { sendPrompt } = await mount();
		await act(async () => setCost(5));
		await act(async () => {
			await engine.takeOver("qwen-coder" as never, "manual", "user");
		});
		await act(async () => setCost(20.5));
		await act(async () => setStatus("idle"));
		expect(sendPrompt).not.toHaveBeenCalled();
	});

	it("lowering the limit below today's spend stops a task that is already running", async () => {
		const { abort } = await mount();
		await act(async () => setCost(5));
		expect(abort).not.toHaveBeenCalled();
		await act(async () => {
			routingSettingsStore.set({ ...DEFAULT_ROUTING_SETTINGS, dailySpendLimitUsd: 3 });
		});
		expect(abort).toHaveBeenCalled();
		expect(engine.banner?.kind).toBe("spend");
	});

	it("a reopened chat's saved total is not counted as today's spend, and does not trip the limit", async () => {
		const { abort } = await mount("completed");
		// Hydration shows the chat's whole history as one jump while nothing runs.
		await act(async () => setCost(45));
		expect(engine.spend?.todayUsd ?? 0).toBe(0);
		expect(engine.spendBlocked).toBe(false);
		expect(abort).not.toHaveBeenCalled();
	});

	it("tells the person when spend history cannot be saved", async () => {
		const real = window.localStorage;
		const setItem = vi.spyOn(Object.getPrototypeOf(real), "setItem").mockImplementation(() => {
			throw new Error("QuotaExceededError");
		});
		await mount("running");
		await act(async () => setCost(1));
		expect(engine.spendHistoryNotSaved).toBe(true);
		setItem.mockRestore();
	});
});
