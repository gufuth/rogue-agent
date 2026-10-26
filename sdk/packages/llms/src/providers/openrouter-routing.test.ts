// MOCK-TRANSPORT tests (labeled): real gateway + real OpenRouter provider
// path with a vi.fn() `fetch`. Nothing here contacts openrouter.ai.
import type { AgentMessage, AgentModelEvent } from "@cline/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createGateway } from "./gateway";
import { setStreamRetrySleepForTests } from "./stream-retry-backoff";

// These suites fail every in-stream attempt on purpose; skip the real
// backoff between the SDK's retries (covered in stream-retry-backoff.test.ts).
beforeAll(() => setStreamRetrySleepForTests(async () => {}));
afterAll(() => setStreamRetrySleepForTests(undefined));

const user = (text: string): AgentMessage => ({
	id: "u1",
	role: "user",
	content: [{ type: "text", text }],
	createdAt: 1,
});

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
const okStream = () =>
	sse([
		{ choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }] },
		{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
		"DONE",
	]);

async function collect(it: AsyncIterable<AgentModelEvent>) {
	const out: AgentModelEvent[] = [];
	for await (const e of it) out.push(e);
	return out;
}
const bodyOf = (init?: RequestInit) =>
	JSON.parse(String(init?.body ?? "{}")) as Record<string, any>;

function gatewayWith(fetchMock: unknown, options?: Record<string, unknown>) {
	return createGateway({
		providerConfigs: [
			{
				providerId: "openrouter",
				apiKey: "test-key-not-real",
				fetch: fetchMock as typeof fetch,
				...(options ? { options } : {}),
			},
		],
	});
}

describe("OpenRouter provider preferences (mocked fetch)", () => {
	it("adds no provider object when nothing is configured", async () => {
		const f = vi.fn(async () => okStream());
		await collect(
			await gatewayWith(f).stream({
				providerId: "openrouter",
				modelId: "moonshotai/kimi-k2.5",
				messages: [user("hi")],
			}),
		);
		expect(bodyOf(f.mock.calls[0]?.[1] as RequestInit)).not.toHaveProperty(
			"provider",
		);
	});

	it("sends same-model failover, privacy and price settings and keeps the exact model", async () => {
		const f = vi.fn(async () => okStream());
		await collect(
			await gatewayWith(f, {
				openRouterRouting: {
					allowFallbacks: true,
					dataCollection: "deny",
					zdr: true,
					ignore: ["SomeProvider"],
					maxPrice: { prompt: 1, completion: 3 },
				},
			}).stream({
				providerId: "openrouter",
				modelId: "qwen/qwen3-coder",
				messages: [user("hi")],
			}),
		);
		const body = bodyOf(f.mock.calls[0]?.[1] as RequestInit);
		expect(body.model).toBe("qwen/qwen3-coder");
		expect(body.provider).toEqual({
			allow_fallbacks: true,
			data_collection: "deny",
			zdr: true,
			ignore: ["SomeProvider"],
			max_price: { prompt: 1, completion: 3 },
		});
	});
});

describe("reasoning from another model (mocked fetch)", () => {
	const history = (producedBy: string): AgentMessage[] => [
		user("q"),
		{
			id: "a1",
			role: "assistant",
			content: [
				{ type: "reasoning", text: "SECRET-CHAIN-OF-THOUGHT" },
				{ type: "text", text: "visible answer" },
			],
			modelInfo: { id: producedBy, provider: "openrouter" },
			createdAt: 2,
		} as AgentMessage,
		user("next"),
	];

	it("never forwards another model's reasoning after a switch", async () => {
		const f = vi.fn(async () => okStream());
		await collect(
			await gatewayWith(f).stream({
				providerId: "openrouter",
				modelId: "deepseek/deepseek-v3.2",
				messages: history("moonshotai/kimi-k2.5"),
			}),
		);
		const raw = String((f.mock.calls[0]?.[1] as RequestInit).body);
		expect(raw).toContain("visible answer");
		expect(raw).not.toContain("SECRET-CHAIN-OF-THOUGHT");
	});

	it("still forwards same-model reasoning (control for the test above)", async () => {
		const f = vi.fn(async () => okStream());
		await collect(
			await gatewayWith(f).stream({
				providerId: "openrouter",
				modelId: "moonshotai/kimi-k2.5",
				messages: history("moonshotai/kimi-k2.5"),
			}),
		);
		const raw = String((f.mock.calls[0]?.[1] as RequestInit).body);
		// If the wire converter drops reasoning for every model this control
		// fails loudly instead of letting the test above pass vacuously.
		expect(raw).toContain("SECRET-CHAIN-OF-THOUGHT");
	});
});

describe("partial tool call JSON (mocked fetch)", () => {
	it("does not emit an executable tool call for arguments cut off mid-stream", async () => {
		const f = vi.fn(async () =>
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
										function: { name: "write_file", arguments: '{"path":"a.t' },
									},
								],
							},
						},
					],
				},
				"DONE",
			]),
		);
		const events = await collect(
			await gatewayWith(f).stream({
				providerId: "openrouter",
				modelId: "moonshotai/kimi-k2.5",
				messages: [user("write a file")],
				tools: [
					{
						name: "write_file",
						description: "write",
						inputSchema: {
							type: "object",
							properties: {
								path: { type: "string" },
								content: { type: "string" },
							},
							required: ["path", "content"],
						},
					},
				],
			}),
		);
		const rejected = events.find(
			(e) =>
				e.type === "tool-call-delta" && (e as any).metadata?.inputParseError,
		);
		expect(rejected).toBeDefined();
		expect(events.at(-1)).toMatchObject({ type: "finish", reason: "error" });
		const complete = events.filter(
			(e) =>
				e.type === "tool-call-delta" &&
				(e as any).input !== undefined &&
				JSON.stringify((e as any).input).includes("a.t"),
		);
		expect(complete).toEqual([]);
	});
});

describe("repairable-looking truncated tool JSON (mocked fetch)", () => {
	it("a stream that ends without a finish reason never yields a runnable tool call", async () => {
		const f = vi.fn(async () =>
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
										function: {
											name: "write_file",
											arguments: '{"path":"a.txt","content":"hi"',
										},
									},
								],
							},
						},
					],
				},
				"DONE",
			]),
		);
		const events = await collect(
			await gatewayWith(f).stream({
				providerId: "openrouter",
				modelId: "moonshotai/kimi-k2.5",
				messages: [user("write a file")],
				tools: [
					{
						name: "write_file",
						description: "write",
						inputSchema: {
							type: "object",
							properties: {
								path: { type: "string" },
								content: { type: "string" },
							},
						},
					},
				],
			}),
		);
		const runnable = events.filter(
			(e) => e.type === "tool-call-delta" && (e as any).input !== undefined,
		);
		expect(runnable).toEqual([]);
		expect(events.at(-1)).toMatchObject({ type: "finish", reason: "error" });
	});
});

describe("abort (mocked fetch)", () => {
	it("an aborted stream makes one request and no fallback request", async () => {
		const ctrl = new AbortController();
		const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
			ctrl.abort();
			throw new DOMException("aborted", "AbortError");
		});
		await collect(
			await gatewayWith(f).stream({
				providerId: "openrouter",
				modelId: "moonshotai/kimi-k2.5",
				messages: [user("hi")],
				signal: ctrl.signal,
			} as never),
		).catch(() => []);
		expect(f).toHaveBeenCalledTimes(1);
	});
});

import { isTruncatedJson, repairMalformedToolCall } from "./ai-sdk";

describe("tool JSON repair boundary", () => {
	it.each([
		['{"path":"a.t', true],
		['{"path":"a.txt"', true],
		['{"a":{"b":1}', true],
		['{"a":"x\\"y"}', false],
		['{"a":1}', false],
	])("isTruncatedJson(%s) = %s", (text, expected) => {
		expect(isTruncatedJson(text)).toBe(expected);
	});

	it("still repairs cosmetic breakage that is not truncation", async () => {
		const out = await repairMalformedToolCall({
			toolCall: { toolCallId: "1", toolName: "t", input: "{'a': 1,}" },
			error: new Error("bad json"),
		});
		expect(out && JSON.parse(out.input)).toEqual({ a: 1 });
	});
});
