// MOCK-TRANSPORT tests: the real OpenRouter provider and gateway run, but
// `fetch` is a vi.fn() that returns canned responses. Nothing here contacts
// openrouter.ai, so these prove request construction only, not live behavior.
import type { AgentMessage, AgentModelEvent } from "@cline/shared";
import { describe, expect, it, vi } from "vitest";
import { createGateway } from "./gateway";

const messages: AgentMessage[] = [
	{
		id: "user_1",
		role: "user",
		content: [{ type: "text", text: "hello" }],
		createdAt: Date.now(),
	},
];

const PROFILE_MODEL_IDS = [
	"moonshotai/kimi-k2.5",
	"qwen/qwen3-coder",
	"deepseek/deepseek-v3.2",
] as const;

function sseResponse(): Response {
	const chunk = (delta: Record<string, unknown>, finish: string | null) =>
		`data: ${JSON.stringify({
			id: "gen-1",
			object: "chat.completion.chunk",
			created: 1,
			model: "echo",
			choices: [{ index: 0, delta, finish_reason: finish }],
		})}\n\n`;
	const body =
		chunk({ role: "assistant", content: "ok" }, null) +
		chunk({}, "stop") +
		"data: [DONE]\n\n";
	return new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

async function collect(
	iterable: AsyncIterable<AgentModelEvent>,
): Promise<AgentModelEvent[]> {
	const events: AgentModelEvent[] = [];
	for await (const event of iterable) {
		events.push(event);
	}
	return events;
}

function parseBody(init?: RequestInit): Record<string, unknown> {
	return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
}

describe("OpenRouter exact model id (mocked fetch)", () => {
	it.each(PROFILE_MODEL_IDS)("sends %s verbatim in the request body", async (modelId) => {
		const fetchMock = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) => sseResponse(),
		);
		const gateway = createGateway({
			providerConfigs: [
				{
					providerId: "openrouter",
					apiKey: "test-key-not-real",
					fetch: fetchMock as unknown as typeof fetch,
				},
			],
		});

		await collect(
			await gateway.stream({
				providerId: "openrouter",
				modelId,
				messages,
			}),
		);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(String(url)).toContain("openrouter.ai/api/v1/chat/completions");
		const body = parseBody(init);
		expect(body.model).toBe(modelId);
		// No sampling value is forced when the caller did not set one.
		expect(body).not.toHaveProperty("temperature");
		expect(body).not.toHaveProperty("top_p");
	});

	it("surfaces an unavailable model as an error and never retries a different model", async () => {
		const fetchMock = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) =>
				new Response(
					JSON.stringify({
						error: {
							code: 404,
							message: "No endpoints found for qwen/qwen3-coder.",
						},
					}),
					{ status: 404, headers: { "content-type": "application/json" } },
				),
		);
		const gateway = createGateway({
			providerConfigs: [
				{
					providerId: "openrouter",
					apiKey: "test-key-not-real",
					fetch: fetchMock as unknown as typeof fetch,
				},
			],
		});

		const outcome = await collect(
			await gateway.stream({
				providerId: "openrouter",
				modelId: "qwen/qwen3-coder",
				messages,
			}),
		).then(
			(events) => ({ events, error: undefined as unknown }),
			(error: unknown) => ({ events: [] as AgentModelEvent[], error }),
		);

		expect(outcome.error).toBeUndefined();
		const finish = outcome.events.find((event) => event.type === "finish");
		expect(finish).toMatchObject({
			reason: "error",
			error: expect.stringContaining("No endpoints found for qwen/qwen3-coder"),
		});
		// Exactly one request, and no text from any substitute model.
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(outcome.events.some((event) => event.type === "text-delta")).toBe(
			false,
		);
		// Every request that went out named the requested model, and only it.
		const models = fetchMock.mock.calls.map(
			([, init]) => parseBody(init).model,
		);
		expect(models.length).toBeGreaterThanOrEqual(1);
		expect(new Set(models)).toEqual(new Set(["qwen/qwen3-coder"]));
	});
});
