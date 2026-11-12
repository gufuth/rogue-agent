import type {
	AgentModel,
	AgentModelEvent,
	AgentModelRequest,
	AgentTool,
} from "@cline/shared";
import { describe, expect, it } from "vitest";
import { AgentRuntime } from "./index";

/** Wave 15, item 2 (D1): parallel tools must not outlive a stopped run. Red first. */

class ScriptedModel implements AgentModel {
	constructor(
		private readonly steps: Array<
			(r: AgentModelRequest) => Iterable<AgentModelEvent>
		>,
	) {}
	async stream(r: AgentModelRequest): Promise<AsyncIterable<AgentModelEvent>> {
		const step = this.steps.shift();
		if (!step) throw new Error("No scripted model step available");
		const events = step(r);
		return (async function* () {
			for (const e of events) yield e;
		})();
	}
}

const call = (id: string, name: string) => ({
	type: "tool-call-delta" as const,
	toolCallId: id,
	toolName: name,
	inputText: "{}",
});

describe("wave 15, item 2: a parallel sibling is aborted and settled before the run returns", () => {
	it("when one post-tool hook throws, the other tool sees an abort and has finished when run() returns", async () => {
		const state = { slowAborted: false, slowFinished: false, slowStarted: false };
		const quick: AgentTool = {
			name: "quick",
			description: "fast",
			inputSchema: { type: "object" },
			executionMode: "parallel",
			async execute() {
				// Let the slow tool start first.
				await new Promise((r) => setTimeout(r, 5));
				return "quick-done";
			},
		} as AgentTool;
		const slow: AgentTool = {
			name: "slow",
			description: "waits for an abort",
			inputSchema: { type: "object" },
			executionMode: "parallel",
			async execute(_input: unknown, context: { signal?: AbortSignal }) {
				state.slowStarted = true;
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, 400);
					context.signal?.addEventListener("abort", () => {
						state.slowAborted = true;
						clearTimeout(timer);
						// Cleanup takes a moment, as a real tool's would.
						setTimeout(resolve, 20);
					});
				});
				state.slowFinished = true;
				return "slow-done";
			},
		} as AgentTool;
		const model = new ScriptedModel([
			() => [
				call("c1", "slow"),
				call("c2", "quick"),
				{ type: "finish", reason: "tool-calls" },
			],
		]);
		const runtime = new AgentRuntime({
			model,
			tools: [slow, quick],
			toolExecution: "parallel",
			hooks: {
				afterTool: ({ toolCall }: { toolCall: { toolName: string } }) => {
					if (toolCall.toolName === "quick") throw new Error("hook broke");
				},
			},
		});
		const result = await runtime.run("go");
		expect(result.status).toBe("failed");
		expect(state.slowStarted).toBe(true);
		expect(state.slowAborted).toBe(true);
		// Nothing may still be running once the run has ended.
		expect(state.slowFinished).toBe(true);
	});

	it("an ordinary stop waits for every dispatched parallel tool to settle", async () => {
		let finished = 0;
		const make = (name: string): AgentTool =>
			({
				name,
				description: name,
				inputSchema: { type: "object" },
				executionMode: "parallel",
				async execute(_i: unknown, context: { signal?: AbortSignal }) {
					await new Promise<void>((resolve) => {
						const t = setTimeout(resolve, 300);
						context.signal?.addEventListener("abort", () => {
							clearTimeout(t);
							setTimeout(resolve, 15);
						});
					});
					finished += 1;
					return name;
				},
			}) as AgentTool;
		const model = new ScriptedModel([
			() => [
				call("c1", "a"),
				call("c2", "b"),
				{ type: "finish", reason: "tool-calls" },
			],
		]);
		const runtime = new AgentRuntime({
			model,
			tools: [make("a"), make("b")],
			toolExecution: "parallel",
		});
		const running = runtime.run("go");
		await new Promise((r) => setTimeout(r, 30));
		runtime.abort();
		await running;
		expect(finished).toBe(2);
	});
});
