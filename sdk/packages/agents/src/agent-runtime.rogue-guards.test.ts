// Rogue Agent build 19: the plain-text tool-call guard and the
// runaway-reasoning notice, driven through the real agent loop with mocked
// model streams.
import type {
	AgentModel,
	AgentModelEvent,
	AgentModelRequest,
	AgentTool,
} from "@cline/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	PLAIN_TEXT_TOOL_CALL_NOTICE,
	PLAIN_TEXT_TOOL_CALL_NUDGE,
} from "./agent-runtime";
import { AgentRuntime } from "./index";
import { REASONING_RUNAWAY_MS } from "./reasoning-runaway";

const readFiles: AgentTool<{ paths: string[] }, string> = {
	name: "read_files",
	description: "Read files",
	inputSchema: { type: "object" },
	async execute() {
		return "contents";
	},
};

const LEAKED =
	'I will read it.\n<tool_call>\n{"name": "read_files", "arguments": {"paths": ["a.ts"]}}\n</tool_call>';

function scriptedModel(turns: AgentModelEvent[][]): {
	model: AgentModel;
	requests: AgentModelRequest[];
} {
	const requests: AgentModelRequest[] = [];
	return {
		requests,
		model: {
			stream: async function* (request) {
				requests.push(request);
				const events = turns[Math.min(requests.length - 1, turns.length - 1)];
				for (const event of events ?? []) yield event;
			},
		},
	};
}

function textTurn(text: string): AgentModelEvent[] {
	return [
		{ type: "text-delta", text },
		{ type: "finish", reason: "stop" },
	];
}

function collectNotices(runtime: AgentRuntime, kind: string) {
	const notices: Array<{
		message: string;
		metadata?: Record<string, unknown>;
	}> = [];
	runtime.subscribe((event) => {
		if (event.type === "status-notice" && event.metadata?.kind === kind) {
			notices.push({ message: event.message, metadata: event.metadata });
		}
	});
	return notices;
}

function lastUserText(request: AgentModelRequest): string {
	const user = [...request.messages].reverse().find((m) => m.role === "user");
	return (
		user?.content
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("") ?? ""
	);
}

describe("plain-text tool-call guard", () => {
	it("says so and sends one corrective follow-up, then the run finishes", async () => {
		const { model, requests } = scriptedModel([
			textTurn(LEAKED),
			textTurn("The file is empty."),
		]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		const notices = collectNotices(runtime, "plain_text_tool_call");
		const result = await runtime.run("Read a.ts");

		expect(result.status).toBe("completed");
		expect(result.outputText).toBe("The file is empty.");
		expect(requests).toHaveLength(2);
		expect(lastUserText(requests[1] as AgentModelRequest)).toBe(
			PLAIN_TEXT_TOOL_CALL_NUDGE,
		);
		expect(notices).toEqual([
			{
				message: PLAIN_TEXT_TOOL_CALL_NOTICE,
				metadata: expect.objectContaining({
					kind: "plain_text_tool_call",
					toolName: "read_files",
					format: "tool_call_tag",
				}),
			},
		]);
		const nudge = result.messages.find(
			(m) =>
				m.role === "user" &&
				m.content.some(
					(p) => p.type === "text" && p.text === PLAIN_TEXT_TOOL_CALL_NUDGE,
				),
		);
		expect(nudge?.metadata).toMatchObject({
			displayRole: "system",
			userRunSpan: 0,
		});
	});

	it("retries once per run, never loops, when the model keeps leaking", async () => {
		const { model, requests } = scriptedModel([textTurn(LEAKED)]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		const notices = collectNotices(runtime, "plain_text_tool_call");
		const result = await runtime.run("Read a.ts");

		expect(result.status).toBe("completed");
		expect(requests).toHaveLength(2);
		expect(notices).toHaveLength(1);
	});

	it("gives a later run its own single retry", async () => {
		const { model, requests } = scriptedModel([textTurn(LEAKED)]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		await runtime.run("first");
		await runtime.continue("second");
		expect(requests).toHaveLength(4);
	});

	it("does nothing for an unknown tool name", async () => {
		const { model, requests } = scriptedModel([
			textTurn(
				'<tool_call>{"name": "get_weather", "arguments": {"city": "Austin"}}</tool_call>',
			),
		]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		const notices = collectNotices(runtime, "plain_text_tool_call");
		const result = await runtime.run("weather?");
		expect(result.status).toBe("completed");
		expect(requests).toHaveLength(1);
		expect(notices).toEqual([]);
	});

	it("does nothing without registered tools", async () => {
		const { model, requests } = scriptedModel([textTurn(LEAKED)]);
		const runtime = new AgentRuntime({ model });
		await runtime.run("hi");
		expect(requests).toHaveLength(1);
	});

	const fencedCall =
		'```json\n{"name": "read_files", "arguments": {"paths": ["a.ts"]}}\n```';

	it("leaves a JSON sample alone when the person asked for one", async () => {
		const { model, requests } = scriptedModel([textTurn(fencedCall)]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		const notices = collectNotices(runtime, "plain_text_tool_call");
		await runtime.run("show me a read_files call as JSON");
		expect(requests).toHaveLength(1);
		expect(notices).toEqual([]);
	});

	it("nudges once for the same JSON reply to an ordinary task", async () => {
		const { model, requests } = scriptedModel([
			textTurn(fencedCall),
			textTurn("It is empty."),
		]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		const notices = collectNotices(runtime, "plain_text_tool_call");
		await runtime.run("read a.ts");
		expect(requests).toHaveLength(2);
		expect(notices).toHaveLength(1);
		expect(notices[0]?.metadata).toMatchObject({ format: "json_object" });
	});

	it("does nothing for normal prose that names a tool", async () => {
		const { model, requests } = scriptedModel([
			textTurn("I used read_files on a.ts; it is empty."),
		]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		await runtime.run("hi");
		expect(requests).toHaveLength(1);
	});

	it("leaves a turn with a real tool call alone", async () => {
		const { model, requests } = scriptedModel([
			[
				{ type: "text-delta", text: LEAKED },
				{
					type: "tool-call-delta",
					toolCallId: "call_1",
					toolName: "read_files",
					inputText: '{"paths":["a.ts"]}',
				},
				{ type: "finish", reason: "tool-calls" },
			],
			textTurn("Done."),
		]);
		const runtime = new AgentRuntime({ model, tools: [readFiles] });
		const notices = collectNotices(runtime, "plain_text_tool_call");
		const result = await runtime.run("Read a.ts");
		expect(result.status).toBe("completed");
		expect(requests).toHaveLength(2);
		expect(notices).toEqual([]);
		expect(lastUserText(requests[1] as AgentModelRequest)).not.toBe(
			PLAIN_TEXT_TOOL_CALL_NUDGE,
		);
	});
});

describe("runaway-reasoning notice", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	function gatedModel(
		before: AgentModelEvent[],
		after: AgentModelEvent[],
	): { model: AgentModel; release: () => void } {
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		return {
			release: () => release(),
			model: {
				stream: async function* () {
					for (const event of before) yield event;
					await gate;
					for (const event of after) yield event;
				},
			},
		};
	}

	it("appears past the time threshold and clears when output starts", async () => {
		vi.useFakeTimers();
		const { model, release } = gatedModel(
			[{ type: "reasoning-delta", text: "hmm" }],
			[
				{ type: "text-delta", text: "Answer" },
				{ type: "finish", reason: "stop" },
			],
		);
		const runtime = new AgentRuntime({ model });
		const notices = collectNotices(runtime, "reasoning_runaway");
		const run = runtime.run("hi");

		await vi.advanceTimersByTimeAsync(REASONING_RUNAWAY_MS - 1_000);
		expect(notices).toEqual([]);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(notices).toHaveLength(1);
		expect(notices[0]?.metadata).toMatchObject({
			phase: "started",
			elapsedMs: REASONING_RUNAWAY_MS,
		});
		// Token count was never reported mid-stream: none is shown.
		expect(notices[0]?.metadata).not.toHaveProperty("reasoningTokens");

		release();
		const result = await run;
		expect(result.status).toBe("completed");
		expect(result.outputText).toBe("Answer");
		expect(notices.map((n) => n.metadata?.phase)).toEqual([
			"started",
			"finished",
		]);
	});

	it("appears on the provider's reasoning-token count, before the time limit", async () => {
		const { model, requests } = scriptedModel([
			[
				{ type: "reasoning-delta", text: "thinking" },
				{
					type: "usage",
					usage: {
						inputTokens: 10,
						outputTokens: 0,
						reasoningTokenCount: 7_000,
					},
				},
				{ type: "text-delta", text: "Answer" },
				{ type: "finish", reason: "stop" },
			],
		]);
		const runtime = new AgentRuntime({ model });
		const notices = collectNotices(runtime, "reasoning_runaway");
		await runtime.run("hi");
		expect(requests).toHaveLength(1);
		expect(notices.map((n) => n.metadata?.phase)).toEqual([
			"started",
			"finished",
		]);
		expect(notices[0]?.metadata).toMatchObject({ reasoningTokens: 7_000 });
	});

	it("clears when the turn ends with no output at all", async () => {
		vi.useFakeTimers();
		const { model, release } = gatedModel(
			[{ type: "reasoning-delta", text: "hmm" }],
			[{ type: "finish", reason: "stop" }],
		);
		const runtime = new AgentRuntime({ model });
		const notices = collectNotices(runtime, "reasoning_runaway");
		const run = runtime.run("hi");
		await vi.advanceTimersByTimeAsync(REASONING_RUNAWAY_MS + 1_000);
		release();
		await run;
		expect(notices.map((n) => n.metadata?.phase)).toEqual([
			"started",
			"finished",
		]);
	});

	it("stays silent when output starts before the threshold", async () => {
		vi.useFakeTimers();
		const { model, release } = gatedModel(
			[
				{ type: "reasoning-delta", text: "hmm" },
				{ type: "text-delta", text: "Answer" },
			],
			[{ type: "finish", reason: "stop" }],
		);
		const runtime = new AgentRuntime({ model });
		const notices = collectNotices(runtime, "reasoning_runaway");
		const run = runtime.run("hi");
		await vi.advanceTimersByTimeAsync(REASONING_RUNAWAY_MS * 2);
		release();
		await run;
		expect(notices).toEqual([]);
	});

	it("stays silent on a slow request that shows no reasoning", async () => {
		vi.useFakeTimers();
		const { model, release } = gatedModel(
			[],
			[
				{ type: "text-delta", text: "Answer" },
				{ type: "finish", reason: "stop" },
			],
		);
		const runtime = new AgentRuntime({ model });
		const notices = collectNotices(runtime, "reasoning_runaway");
		const run = runtime.run("hi");
		await vi.advanceTimersByTimeAsync(REASONING_RUNAWAY_MS * 2);
		release();
		await run;
		expect(notices).toEqual([]);
	});
});

describe("local max-tokens empty visible reply guard", () => {
	it("fails immediately on local max-tokens when reasoning used the whole reply limit", async () => {
		let calls = 0;
		const model: AgentModel = {
			id: "ternary-bonsai-2.5-27b",
			name: "Ternary Bonsai",
			providerId: "lmstudio",
			async *stream() {
				calls += 1;
				yield { type: "reasoning-delta", text: "Thinking deeply..." };
				yield { type: "finish", reason: "max-tokens" };
			},
		};
		const runtime = new AgentRuntime({ model });
		const res = await runtime.run("hi");
		expect(res.status).toBe("failed");
		expect(res.error?.message).toMatch(/entire reply limit on hidden thinking/i);
		expect(calls).toBe(1);
	});
});
