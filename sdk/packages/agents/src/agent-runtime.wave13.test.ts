import type {
	AgentModel,
	AgentModelEvent,
	AgentModelRequest,
	AgentTool,
} from "@cline/shared";
import { describe, expect, it, vi } from "vitest";
import { AgentRuntime } from "./index";

/**
 * Wave 13 SDK audit regressions (items 5, 6, 15, 18a, 18b). Written red first.
 */

class ScriptedModel implements AgentModel {
	public readonly requests: AgentModelRequest[] = [];

	constructor(
		private readonly steps: Array<
			(
				request: AgentModelRequest,
			) => Iterable<AgentModelEvent> | AsyncIterable<AgentModelEvent>
		>,
	) {}

	async stream(
		request: AgentModelRequest,
	): Promise<AsyncIterable<AgentModelEvent>> {
		this.requests.push(request);
		const step = this.steps.shift();
		if (!step) {
			throw new Error("No scripted model step available");
		}
		return toAsyncIterable(step(request));
	}
}

async function* toAsyncIterable(
	events: Iterable<AgentModelEvent> | AsyncIterable<AgentModelEvent>,
): AsyncIterable<AgentModelEvent> {
	for await (const event of events) {
		yield event;
	}
}

function recordingTool(name: string, ran: string[]): AgentTool {
	return {
		name,
		description: "records runs",
		inputSchema: { type: "object" },
		async execute(input: unknown) {
			ran.push(`${name}:${JSON.stringify(input)}`);
			return "ok";
		},
	};
}

describe("item 5: cut-off tool call is never executed", () => {
	it("withholds the last call on three consecutive output-limit cut-offs and ends the run", async () => {
		const ran: string[] = [];
		const cutOffStep = () => [
			{
				type: "tool-call-delta" as const,
				toolCallId: "w1",
				toolName: "worker",
				input: { text: "maybe-cut" },
			},
			{ type: "finish" as const, reason: "max-tokens" as const },
		];
		const model = new ScriptedModel([cutOffStep, cutOffStep, cutOffStep]);
		const runtime = new AgentRuntime({
			model,
			tools: [recordingTool("worker", ran)],
		});

		const result = await runtime.run("write the big file");

		expect(ran).toEqual([]);
		expect(model.requests).toHaveLength(3);
		expect(result.status).toBe("failed");
		expect(result.error?.message).toMatch(/cut off/i);
		// The partial assistant reply stays in the transcript.
		expect(result.messages.some((m) => m.role === "assistant")).toBe(true);
		// Every withheld call still has a paired tool result.
		const toolResults = result.messages
			.filter((m) => m.role === "tool")
			.flatMap((m) => m.content);
		expect(toolResults).toHaveLength(3);
	});
});

describe("item 6: stop prevents later tool calls in a batch", () => {
	it("does not run the second call when the run is aborted during the first", async () => {
		const ran: string[] = [];
		let runtime: AgentRuntime;
		const first: AgentTool = {
			name: "first",
			description: "aborts the run while running",
			inputSchema: { type: "object" },
			async execute() {
				ran.push("first");
				runtime.abort("user stop");
				return "done";
			},
		};
		const model = new ScriptedModel([
			() => [
				{
					type: "tool-call-delta",
					toolCallId: "c1",
					toolName: "first",
					input: {},
				},
				{
					type: "tool-call-delta",
					toolCallId: "c2",
					toolName: "second",
					input: {},
				},
				{ type: "finish", reason: "tool-calls" },
			],
		]);
		runtime = new AgentRuntime({
			model,
			tools: [first, recordingTool("second", ran)],
		});

		const result = await runtime.run("go");

		expect(ran).toEqual(["first"]);
		expect(result.status).toBe("aborted");
	});

	it("does not run any call when the run is aborted while preparing (approval wait)", async () => {
		const ran: string[] = [];
		let runtime: AgentRuntime;
		const model = new ScriptedModel([
			() => [
				{
					type: "tool-call-delta",
					toolCallId: "c1",
					toolName: "first",
					input: {},
				},
				{ type: "finish", reason: "tool-calls" },
			],
		]);
		runtime = new AgentRuntime({
			model,
			tools: [recordingTool("first", ran)],
			toolPolicies: { first: { autoApprove: false } },
			requestToolApproval: async () => {
				runtime.abort("user stop during approval");
				return { approved: true };
			},
		});

		const result = await runtime.run("go");

		expect(ran).toEqual([]);
		expect(result.status).toBe("aborted");
	});
});

describe("item 15: provider error retry is an explicit option", () => {
	const errorStep = () => [
		{
			type: "finish" as const,
			reason: "error" as const,
			error: "Provider returned error",
		},
	];

	it("makes exactly one request when providerErrorRetry is false", async () => {
		vi.useFakeTimers();
		try {
			const model = new ScriptedModel([
				errorStep,
				errorStep,
				errorStep,
				errorStep,
			]);
			const runtime = new AgentRuntime({ model, providerErrorRetry: false });

			const promise = runtime.run("hi");
			await vi.runAllTimersAsync();
			const result = await promise;

			expect(result.status).toBe("failed");
			expect(model.requests).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps the existing retry behaviour when the option is true", async () => {
		vi.useFakeTimers();
		try {
			const model = new ScriptedModel([
				errorStep,
				() => [
					{ type: "text-delta", text: "recovered" },
					{ type: "finish", reason: "stop" },
				],
			]);
			const runtime = new AgentRuntime({ model, providerErrorRetry: true });

			const promise = runtime.run("hi");
			await vi.runAllTimersAsync();
			const result = await promise;

			expect(result.status).toBe("completed");
			expect(model.requests).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("item 18a: restore and run ownership", () => {
	it("restore waits for the old run to settle before replacing state", async () => {
		const toolGate = Promise.withResolvers<void>();
		const toolStarted = Promise.withResolvers<void>();
		const slow: AgentTool = {
			name: "slow",
			description: "waits for the gate",
			inputSchema: { type: "object" },
			async execute() {
				toolStarted.resolve();
				await toolGate.promise;
				return "late";
			},
		};
		const model = new ScriptedModel([
			() => [
				{
					type: "tool-call-delta",
					toolCallId: "s1",
					toolName: "slow",
					input: {},
				},
				{ type: "finish", reason: "tool-calls" },
			],
		]);
		const runtime = new AgentRuntime({ model, tools: [slow] });

		const oldRun = runtime.run("first");
		await toolStarted.promise;
		const restored = [
			{ role: "user" as const, content: [{ type: "text" as const, text: "kept" }] },
		];
		const pending = runtime.restore(restored);

		// Old run still unwinding: state must not have been reset underneath it.
		expect(runtime.snapshot().status).toBe("running");

		toolGate.resolve();
		await pending;
		const oldResult = await oldRun;

		expect(oldResult.status).toBe("aborted");
		const snap = runtime.snapshot();
		expect(snap.status).toBe("idle");
		expect(snap.messages).toHaveLength(1);
		expect(JSON.stringify(snap.messages[0])).toContain("kept");
	});

	it("a new run keeps its own abort controller while the old run unwinds", async () => {
		const hookGate = Promise.withResolvers<void>();
		const hookEntered = Promise.withResolvers<void>();
		let afterRunCalls = 0;
		const streamStarted = Promise.withResolvers<AbortSignal | undefined>();
		const secondStreamHold = Promise.withResolvers<void>();
		const model = new ScriptedModel([
			// Run A: blocks until aborted.
			async function* (request) {
				await new Promise<void>((_resolve, reject) => {
					request.signal?.addEventListener(
						"abort",
						() => reject(request.signal?.reason),
						{ once: true },
					);
				});
			},
			// Run B: holds the stream open and reports its signal.
			async function* (request) {
				streamStarted.resolve(request.signal);
				await secondStreamHold.promise;
				yield { type: "text-delta", text: "b" };
				yield { type: "finish", reason: "stop" };
			},
		]);
		const runtime = new AgentRuntime({
			model,
			hooks: {
				afterRun: async () => {
					afterRunCalls += 1;
					if (afterRunCalls === 1) {
						hookEntered.resolve();
						await hookGate.promise;
					}
				},
			},
		});

		const runA = runtime.run("a");
		await vi.waitFor(() => expect(model.requests).toHaveLength(1));
		runtime.abort("stop a");
		await hookEntered.promise; // A is now in its catch block, still unwinding.

		const runB = runtime.run("b");
		const signalB = await streamStarted.promise;
		expect(signalB?.aborted).toBe(false);

		hookGate.resolve();
		await runA; // A's finally has run.

		runtime.abort("stop b");
		expect(signalB?.aborted).toBe(true);

		secondStreamHold.resolve();
		await runB;
	});
});

describe("item 18b: listener failures do not break execution", () => {
	it("still appends the tool result when a listener throws on tool-finished", async () => {
		const ran: string[] = [];
		const model = new ScriptedModel([
			() => [
				{
					type: "tool-call-delta",
					toolCallId: "t1",
					toolName: "worker",
					input: { a: 1 },
				},
				{ type: "finish", reason: "tool-calls" },
			],
			() => [
				{ type: "text-delta", text: "done" },
				{ type: "finish", reason: "stop" },
			],
		]);
		const runtime = new AgentRuntime({
			model,
			tools: [recordingTool("worker", ran)],
		});
		runtime.subscribe((event) => {
			if (event.type === "tool-finished") {
				throw new Error("listener exploded");
			}
		});

		const result = await runtime.run("go");

		expect(ran).toHaveLength(1);
		expect(result.status).toBe("completed");
		const toolMessage = result.messages.find((m) => m.role === "tool");
		expect(toolMessage).toBeDefined();
		// Second request must carry the paired tool result.
		expect(JSON.stringify(model.requests[1]?.messages)).toContain("t1");
	});

	it("does not leak an unhandled rejection when a hook throws on a fire-and-forget event", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			const emitting: AgentTool = {
				name: "emitting",
				description: "emits an update",
				inputSchema: { type: "object" },
				async execute(_input, context) {
					context.emitUpdate?.({ progress: 1 });
					return "ok";
				},
			};
			const model = new ScriptedModel([
				() => [
					{
						type: "tool-call-delta",
						toolCallId: "e1",
						toolName: "emitting",
						input: {},
					},
					{ type: "finish", reason: "tool-calls" },
				],
				() => [
					{ type: "text-delta", text: "done" },
					{ type: "finish", reason: "stop" },
				],
			]);
			const runtime = new AgentRuntime({
				model,
				tools: [emitting],
				hooks: {
					onEvent: async (event) => {
						if (event.type === "tool-updated") {
							throw new Error("hook exploded on update");
						}
					},
				},
			});

			const result = await runtime.run("go");
			await new Promise((resolve) => setTimeout(resolve, 20));

			expect(result.status).toBe("completed");
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});
});
