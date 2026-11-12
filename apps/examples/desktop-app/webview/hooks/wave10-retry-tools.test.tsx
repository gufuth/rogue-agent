// @vitest-environment jsdom
//
// Wave 10, item 5: a retry must never repeat a command that may have half run.
// The routing engine used to tell the retry rules that no tool was in flight,
// whatever the transcript showed.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type {
	ChatMessage,
	ChatSessionConfig,
	ChatSessionStatus,
} from "@/lib/chat-schema";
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

const user = (id: string, content: string, createdAt: number): ChatMessage => ({
	id,
	sessionId: "sess-1",
	role: "user",
	content,
	createdAt,
});
const tool = (id: string, result: unknown | undefined, createdAt: number): ChatMessage => ({
	id,
	sessionId: "sess-1",
	role: "tool",
	content: JSON.stringify({
		toolName: "run_commands",
		input: { commands: ["npm install"] },
		...(result === undefined ? {} : { result }),
	}),
	meta: { toolName: "run_commands", toolCallId: id },
	createdAt,
});

let root: Root;
let host: HTMLDivElement;
let engine: ReturnType<typeof useRoutingEngine>;
let setStatus: (value: ChatSessionStatus) => void;
let setError: (value: string | null) => void;

function Harness({
	messages,
	sendPrompt,
}: {
	messages: ChatMessage[];
	sendPrompt: SendMock;
}) {
	const [config, setConfig] = useState(baseConfig);
	const [status, setStatusState] = useState<ChatSessionStatus>("running");
	const [error, setErrorState] = useState<string | null>(null);
	setStatus = setStatusState;
	setError = setErrorState;
	engine = useRoutingEngine({
		sessionId: "sess-1",
		status,
		error,
		messages,
		config,
		totalCostUsd: 0,
		setConfig,
		sendPrompt,
		abort: async () => undefined,
	});
	return null;
}

async function mount(messages: ChatMessage[]) {
	const sendPrompt: SendMock = vi.fn(async (_prompt: string) => true);
	await act(async () => {
		root.render(<Harness messages={messages} sendPrompt={sendPrompt} />);
	});
	return sendPrompt;
}

beforeEach(() => {
	window.localStorage.clear();
	routingSettingsStore.set({
		...DEFAULT_ROUTING_SETTINGS,
		autoRetryTransient: true,
	});
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	vi.useFakeTimers();
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	vi.useRealTimers();
});

describe("wave 10, item 5: a retry never repeats a half-run command", () => {
	it("offers no retry and sends nothing when a command started and never reported back", async () => {
		const sendPrompt = await mount([
			user("u1", "Install the packages", 1),
			tool("t1", undefined, 2),
		]);
		await act(async () => {
			setStatus("failed");
			setError("503 Service Unavailable");
		});
		await act(async () => {
			vi.advanceTimersByTime(60_000);
		});
		expect(sendPrompt).not.toHaveBeenCalled();
		expect(engine.banner?.retry).toBeNull();
		expect(engine.banner?.headline ?? "").toMatch(/check the workspace/i);
	});

	it("a command that finished does not block the automatic retry", async () => {
		const sendPrompt = await mount([
			user("u1", "Install the packages", 1),
			tool("t1", { success: true, output: "done" }, 2),
		]);
		await act(async () => {
			setStatus("failed");
			setError("503 Service Unavailable");
		});
		await act(async () => {
			vi.advanceTimersByTime(60_000);
		});
		expect(sendPrompt).toHaveBeenCalledTimes(1);
	});
});
