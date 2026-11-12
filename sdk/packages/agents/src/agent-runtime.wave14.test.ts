import type {
	AgentModel,
	AgentModelEvent,
	AgentModelRequest,
	AgentTool,
} from "@cline/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentRuntime } from "./index";

/** Wave 14 SDK audit regressions (items 36, 38, 42). Written red first. */

class ScriptedModel implements AgentModel {
	public readonly requests: AgentModelRequest[] = [];
	constructor(
		private readonly steps: Array<
			(r: AgentModelRequest) => Iterable<AgentModelEvent>
		>,
	) {}
	async stream(r: AgentModelRequest): Promise<AsyncIterable<AgentModelEvent>> {
		this.requests.push(r);
		const step = this.steps.shift();
		if (!step) throw new Error("No scripted model step available");
		const events = step(r);
		return (async function* () {
			for (const e of events) yield e;
		})();
	}
}

function tool(name: string, ran: string[]): AgentTool {
	return {
		name,
		description: "records",
		inputSchema: { type: "object" },
		executionMode: "sequential",
		async execute() {
			ran.push(name);
			return "done:" + name;
		},
	} as AgentTool;
}

const call = (id: string, name: string) => ({
	type: "tool-call-delta" as const,
	toolCallId: id,
	toolName: name,
	inputText: "{}",
});

function toolResultIds(messages: Array<{ role: string; content: unknown }>) {
	return messages
		.filter((m) => m.role === "tool")
		.flatMap((m) => m.content as Array<{ type: string; toolCallId?: string }>)
		.filter((p) => p.type === "tool-result")
		.map((p) => p.toolCallId);
}

describe("item 36: a finished tool result is recorded before post-tool hooks", () => {
	it("a post-tool hook that stops the run does not lose the result", async () => {
		const ran: string[] = [];
		const model = new ScriptedModel([
			() => [call("c1", "edit"), { type: "finish", reason: "tool-calls" }],
		]);
		const runtime = new AgentRuntime({
			model,
			tools: [tool("edit", ran)],
			hooks: { afterTool: () => ({ stop: true, reason: "hook stop" }) },
		});
		const result = await runtime.run("go");
		expect(ran).toEqual(["edit"]);
		expect(toolResultIds(result.messages as never)).toContain("c1");
	});

	it("a hook that throws on the first call still pairs both calls", async () => {
		const ran: string[] = [];
		const model = new ScriptedModel([
			() => [
				call("c1", "first"),
				call("c2", "second"),
				{ type: "finish", reason: "tool-calls" },
			],
		]);
		const runtime = new AgentRuntime({
			model,
			tools: [tool("first", ran), tool("second", ran)],
			hooks: {
				afterTool: () => {
					throw new Error("hook broke");
				},
			},
		});
		const result = await runtime.run("go");
		const ids = toolResultIds(result.messages as never);
		expect(ids).toContain("c1");
		expect(ids).toContain("c2");
		const second = JSON.stringify(
			(result.messages as Array<{ role: string; content: unknown }>).filter(
				(m) => m.role === "tool",
			),
		);
		expect(second).toContain("done:first");
		expect(second).toMatch(/not run/i);
	});
});

describe("item 38: after-run hooks run once and a terminal event always follows", () => {
	it("a failing after-run hook is not run a second time and the run still ends with one terminal event", async () => {
		const calls = vi.fn();
		const events: string[] = [];
		const model = new ScriptedModel([
			() => [
				{ type: "text-delta", text: "hi" },
				{ type: "finish", reason: "stop" },
			],
		]);
		const runtime = new AgentRuntime({
			model,
			hooks: {
				afterRun: () => {
					calls();
					throw new Error("persist failed");
				},
				onEvent: (e: { type: string }) => {
					events.push(e.type);
				},
			},
		} as never);
		const result = await runtime.run("hello").catch((e: unknown) => e);
		expect(calls).toHaveBeenCalledTimes(1);
		expect(result).not.toBeInstanceOf(Error);
		expect(
			events.filter((t) => t === "run-finished" || t === "run-failed"),
		).toHaveLength(1);
	});
});

describe("item 42: provider retry is off unless asked for", () => {
	const saved = process.env.ROGUE_PROVIDER_ERROR_RETRY;
	afterEach(() => {
		if (saved === undefined) delete process.env.ROGUE_PROVIDER_ERROR_RETRY;
		else process.env.ROGUE_PROVIDER_ERROR_RETRY = saved;
		vi.useRealTimers();
	});
	const errorStep = () => [
		{ type: "finish" as const, reason: "error" as const, error: "Provider returned error" },
	];

	it("with nothing configured, a provider error is tried once", async () => {
		delete process.env.ROGUE_PROVIDER_ERROR_RETRY;
		vi.useFakeTimers();
		const model = new ScriptedModel([errorStep, errorStep, errorStep, errorStep]);
		const runtime = new AgentRuntime({ model });
		const p = runtime.run("hi");
		await vi.runAllTimersAsync();
		await p;
		expect(model.requests).toHaveLength(1);
	});

	it("the environment can still switch it on", async () => {
		process.env.ROGUE_PROVIDER_ERROR_RETRY = "1";
		vi.useFakeTimers();
		const model = new ScriptedModel([
			errorStep,
			() => [
				{ type: "text-delta", text: "ok" },
				{ type: "finish", reason: "stop" },
			],
		]);
		const runtime = new AgentRuntime({ model });
		const p = runtime.run("hi");
		await vi.runAllTimersAsync();
		await p;
		expect(model.requests).toHaveLength(2);
	});
});
