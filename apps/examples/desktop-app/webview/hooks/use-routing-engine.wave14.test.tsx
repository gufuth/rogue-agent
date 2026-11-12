// @vitest-environment jsdom
//
// Wave 14, item 3: a user Stop must cancel a pending model takeover, even
// though the takeover's own abort set the internal-abort flag. MOCK-TRANSPORT.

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
	userStop: () => void;
};
let root: Root;
let host: HTMLDivElement;
let probe: Probe;

function Harness({ sendPrompt }: { sendPrompt: SendMock }) {
	const [config, setConfig] = useState(baseConfig);
	const [status, setStatus] = useState<ChatSessionStatus>("running");
	const [stopGen, setStopGen] = useState(0);
	const engine = useRoutingEngine({
		sessionId: "sess-1",
		status,
		error: null,
		messages: [
			{ id: "u1", sessionId: "sess-1", role: "user", content: "Add a retry button", createdAt: 1 },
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

describe("wave 14, item 3: user Stop cancels a pending takeover", () => {
	it("takeover pending, user presses Stop, no send happens", async () => {
		const sendPrompt: SendMock = vi.fn(async () => true);
		await act(async () => {
			root.render(<Harness sendPrompt={sendPrompt} />);
		});
		// The takeover aborts the run (status still running), then waits for idle.
		await act(async () => {
			await probe.engine.takeOver("qwen-coder");
		});
		expect(probe.config.model).toBe("qwen/qwen3-coder-next");
		expect(sendPrompt).not.toHaveBeenCalled();
		// The user presses Stop while the handoff is pending; the run then ends.
		await act(async () => {
			probe.userStop();
			probe.setStatus("cancelled");
		});
		await act(async () => {
			probe.setStatus("idle");
		});
		expect(sendPrompt).not.toHaveBeenCalled();
	});

	it("without a user Stop the handoff is still sent once", async () => {
		const sendPrompt: SendMock = vi.fn(async () => true);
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
	});
});
