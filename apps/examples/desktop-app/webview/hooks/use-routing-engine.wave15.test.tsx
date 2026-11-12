// @vitest-environment jsdom
//
// Wave 15, items 6, 7, 11 (B2, B3, B5): a model takeover belongs to the chat it
// started in; "Continue with another model" works after Stop; a handoff that
// was not accepted is kept and can be sent again. MOCK-TRANSPORT.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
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
	model: "deepseek/deepseek-v4.1-flash",
	mode: "act",
	apiKey: "",
	enableTools: true,
};

type SendMock = Mock<(prompt: string) => Promise<boolean>>;
type Probe = {
	engine: ReturnType<typeof useRoutingEngine>;
	config: ChatSessionConfig;
	setStatus: (s: ChatSessionStatus) => void;
	setSession: (id: string) => void;
	userStop: () => void;
};
let root: Root;
let host: HTMLDivElement;
let probe: Probe;

function Harness({ sendPrompt }: { sendPrompt: SendMock }) {
	const [config, setConfig] = useState(baseConfig);
	const [status, setStatus] = useState<ChatSessionStatus>("running");
	const [stopGen, setStopGen] = useState(0);
	const [sessionId, setSession] = useState("sess-1");
	const engine = useRoutingEngine({
		sessionId,
		status,
		error: null,
		messages: [
			{ id: "u1", sessionId, role: "user", content: "Add a retry button", createdAt: 1 },
		],
		config,
		totalCostUsd: 0,
		setConfig,
		sendPrompt,
		abort: async () => undefined,
		userStopGeneration: stopGen,
	});
	probe = {
		engine,
		config,
		setStatus,
		setSession,
		userStop: () => setStopGen((n) => n + 1),
	};
	return null;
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
});

describe("wave 15, item 6 (B2): a takeover never sends into another chat", () => {
	it("takeover pending in chat 1, the user opens chat 2, nothing is sent", async () => {
		const sendPrompt: SendMock = vi.fn(async () => true);
		await act(async () => {
			root.render(<Harness sendPrompt={sendPrompt} />);
		});
		await act(async () => {
			await probe.engine.takeOver("qwen-coder");
		});
		await act(async () => {
			probe.setSession("sess-2");
		});
		await act(async () => {
			probe.setStatus("idle");
		});
		expect(sendPrompt).not.toHaveBeenCalled();
	});
});

describe("wave 15, item 7 (B3): Continue with another model works after Stop", () => {
	it("after the user pressed Stop, the explicit click still switches and sends", async () => {
		const sendPrompt: SendMock = vi.fn(async () => true);
		await act(async () => {
			root.render(<Harness sendPrompt={sendPrompt} />);
		});
		await act(async () => {
			probe.userStop();
			probe.setStatus("cancelled");
		});
		let ok = false;
		await act(async () => {
			ok = await probe.engine.continueWithAnotherModel();
		});
		expect(ok).toBe(true);
		expect(probe.config.model).not.toBe("deepseek/deepseek-v4.1-flash");
		await act(async () => {
			probe.setStatus("idle");
		});
		expect(sendPrompt).toHaveBeenCalledTimes(1);
	});
});

describe("wave 15, item 11 (B5): an unaccepted handoff is kept and can be sent again", () => {
	it("a rejected handoff shows a notice, stays, and the retry sends it", async () => {
		const sendPrompt: SendMock = vi.fn(async () => false);
		await act(async () => {
			root.render(<Harness sendPrompt={sendPrompt} />);
		});
		await act(async () => {
			await probe.engine.takeOver("qwen-coder");
		});
		await act(async () => {
			probe.setStatus("cancelled");
		});
		await act(async () => {
			probe.setStatus("idle");
		});
		expect(sendPrompt).toHaveBeenCalledTimes(1);
		const firstPrompt = sendPrompt.mock.calls[0]?.[0];
		expect(probe.engine.banner?.headline).toMatch(/did not go through/i);
		expect(probe.engine.banner?.retry).not.toBeNull();
		sendPrompt.mockImplementation(async () => true);
		await act(async () => {
			await probe.engine.retryNow();
		});
		expect(sendPrompt).toHaveBeenCalledTimes(2);
		expect(sendPrompt.mock.calls[1]?.[0]).toBe(firstPrompt);
		expect(probe.engine.banner).toBeNull();
	});
});
