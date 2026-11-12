// @vitest-environment jsdom
//
// Wave 13, item 9: opening a day-old chat must not book its saved cost as
// today's spend. Hydration sets the status to "starting"; that is not a run.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
	workspaceRoot: "C:\work\app",
	environmentId: "local",
	provider: "openrouter",
	model: "deepseek/deepseek-v4.1-flash",
	mode: "act",
	apiKey: "",
	enableTools: true,
};

let root: Root;
let host: HTMLDivElement;
let engine: ReturnType<typeof useRoutingEngine>;
let setCost: (value: number) => void;
let setStatus: (value: ChatSessionStatus) => void;
let setHydrating: (value: boolean) => void;

function Harness() {
	const [config, setConfig] = useState(baseConfig);
	const [status, setStatusState] = useState<ChatSessionStatus>("starting");
	const [cost, setCostState] = useState(0);
	const [hydrating, setHydratingState] = useState(true);
	setCost = setCostState;
	setStatus = setStatusState;
	setHydrating = setHydratingState;
	engine = useRoutingEngine({
		sessionId: "old-sess",
		status,
		error: null,
		messages: [
			{ id: "u1", sessionId: "old-sess", role: "user", content: "yesterday", createdAt: 1 },
		],
		config,
		totalCostUsd: cost,
		hydrating,
		setConfig,
		sendPrompt: async () => true,
		abort: async () => undefined,
	});
	return null;
}

beforeEach(async () => {
	window.localStorage.clear();
	resetGuardedStorageMemoryForTests();
	routingSettingsStore.set({ ...DEFAULT_ROUTING_SETTINGS });
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root.render(<Harness />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

describe("wave 13, item 9: hydration is not a live run", () => {
	it("opening a day-old session adds nothing to today's spend", async () => {
		// History loads while the status reads "starting"; its cost shows up as a jump.
		await act(async () => setCost(45));
		await act(async () => {
			setHydrating(false);
			setStatus("completed");
		});
		expect(engine.spend?.todayUsd ?? 0).toBe(0);
		expect(engine.spendBlocked).toBe(false);
	});

	it("a real run after the chat is open still counts", async () => {
		await act(async () => {
			setCost(45);
			setHydrating(false);
			setStatus("completed");
		});
		await act(async () => setStatus("running"));
		await act(async () => setCost(45.5));
		expect(engine.spend?.todayUsd ?? 0).toBeCloseTo(0.5, 5);
	});
});
