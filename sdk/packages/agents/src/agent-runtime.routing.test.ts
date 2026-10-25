// MOCK-TRANSPORT tests (labeled): the real AgentRuntime and the real llms
// gateway/OpenRouter provider run; only `fetch` is a vi.fn(). Nothing contacts
// openrouter.ai. They prove runtime behavior for the routing directive:
// Stop blocks retries, a completed tool is never replayed.
import { createGateway } from "@cline/llms";
import type { AgentTool } from "@cline/shared";
import { describe, expect, it, vi } from "vitest";
import { AgentRuntime } from "./index";

function sse(chunks: Array<Record<string, unknown> | "DONE">): Response {
	const body = chunks
		.map((c) =>
			c === "DONE"
				? "data: [DONE]\n\n"
				: `data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", created: 1, model: "m", ...c })}\n\n`,
		)
		.join("");
	return new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

const textStop = (text: string) =>
	sse([
		{ choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
		{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
		"DONE",
	]);

const toolCall = () =>
	sse([
		{
			choices: [
				{
					index: 0,
					delta: {
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: "call_1",
								type: "function",
								function: { name: "touch", arguments: '{"path":"a.txt"}' },
							},
						],
					},
				},
			],
		},
		{ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
		"DONE",
	]);

const unavailable = () =>
	new Response(
		JSON.stringify({
			error: { code: 503, message: "Provider returned error" },
		}),
		{
			status: 503,
			headers: { "content-type": "application/json" },
		},
	);

function modelFor(fetchMock: unknown, modelId = "moonshotai/kimi-k2.5") {
	return createGateway({
		providerConfigs: [
			{
				providerId: "openrouter",
				apiKey: "test-key-not-real",
				fetch: fetchMock as typeof fetch,
			},
		],
	}).createAgentModel({ providerId: "openrouter", modelId });
}

describe("routing directive, real runtime + gateway (mocked fetch)", () => {
	it("Stop blocks any further request: no retry and no fallback after abort", async () => {
		let runtime: AgentRuntime | undefined;
		const f = vi.fn(async () => {
			runtime?.abort("user stop");
			return unavailable();
		});
		runtime = new AgentRuntime({ model: modelFor(f) });
		const result = await runtime.run("hello");
		const callsAtStop = f.mock.calls.length;
		await new Promise((r) => setTimeout(r, 150));
		expect(result.status).toBe("aborted");
		expect(callsAtStop).toBeLessThanOrEqual(1);
		expect(f.mock.calls.length).toBe(callsAtStop);
	});

	it("a completed tool call is not executed again when the next request fails and retries", async () => {
		vi.useFakeTimers();
		try {
			const execute = vi.fn(async () => ({ ok: true }));
			const tool: AgentTool<{ path: string }, { ok: boolean }> = {
				name: "touch",
				description: "touch a file",
				inputSchema: {
					type: "object",
					properties: { path: { type: "string" } },
				},
				execute,
			};
			const queue = [
				toolCall,
				unavailable,
				unavailable,
				unavailable,
				() => textStop("done"),
			];
			const f = vi.fn(async () =>
				(queue.shift() ?? (() => textStop("done")))(),
			);
			const runtime = new AgentRuntime({ model: modelFor(f), tools: [tool] });
			const run = runtime.run("make a.txt");
			await vi.runAllTimersAsync();
			const result = await run;
			expect(execute).toHaveBeenCalledTimes(1);
			expect(result.status).toBe("completed");
		} finally {
			vi.useRealTimers();
		}
	});

	it("an unavailable model ends as an error without any other model being requested", async () => {
		vi.useFakeTimers();
		try {
			const f = vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							error: {
								code: 404,
								message: "No endpoints found for qwen/qwen3-coder.",
							},
						}),
						{
							status: 404,
							headers: { "content-type": "application/json" },
						},
					),
			);
			const runtime = new AgentRuntime({
				model: modelFor(f, "qwen/qwen3-coder"),
			});
			const run = runtime.run("hello");
			await vi.runAllTimersAsync();
			const result = await run;
			expect(result.status).not.toBe("completed");
			const models = f.mock.calls.map(
				([, init]) => JSON.parse(String((init as RequestInit).body)).model,
			);
			expect(new Set(models)).toEqual(new Set(["qwen/qwen3-coder"]));
		} finally {
			vi.useRealTimers();
		}
	});
});
