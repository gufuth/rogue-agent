// MOCK-TRANSPORT tests (labeled): real gateway + real OpenRouter provider with
// a vi.fn() `fetch`. Nothing here contacts openrouter.ai.
// LIVE_APP_TESTS_6 bug 5: the AI SDK's own retries were invisible.
import type { AgentModelEvent } from "@cline/shared";
import { describe, expect, it, vi } from "vitest";
import { summarizeAttempts } from "./ai-sdk";
import { createGateway } from "./gateway";

const okStream = () =>
	new Response(
		[
			{ choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }] },
			{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
		]
			.map(
				(c) =>
					`data: ${JSON.stringify({ id: "g", object: "chat.completion.chunk", created: 1, model: "m", ...c })}\n\n`,
			)
			.join("") + "data: [DONE]\n\n",
		{ status: 200, headers: { "content-type": "text/event-stream" } },
	);
// A small retry-after-ms keeps the test fast; the AI SDK honors it.
const fail503 = () =>
	Response.json(
		{ error: { code: 503, message: "Provider returned error" } },
		{ status: 503, headers: { "retry-after-ms": "20" } },
	);

async function finishOf(f: ReturnType<typeof vi.fn>) {
	const gateway = createGateway({
		providerConfigs: [
			{ providerId: "openrouter", apiKey: "test-key-not-real", fetch: f as unknown as typeof fetch },
		],
	});
	const out: AgentModelEvent[] = [];
	for await (const e of await gateway.stream({
		providerId: "openrouter",
		modelId: "moonshotai/kimi-k2.5",
		messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }], createdAt: 1 }],
	}))
		out.push(e);
	return out.find((e) => e.type === "finish") as Extract<AgentModelEvent, { type: "finish" }>;
}

describe("provider attempts on the finish event (mocked fetch)", () => {
	it("reports nothing when the request went out once", async () => {
		const f = vi.fn(async () => okStream());
		const finish = await finishOf(f);
		expect(f).toHaveBeenCalledTimes(1);
		expect(finish.providerAttempts).toBeUndefined();
	});

	it("reports the retries the SDK made before a success", async () => {
		const f = vi
			.fn()
			.mockImplementationOnce(async () => fail503())
			.mockImplementationOnce(async () => fail503())
			.mockImplementation(async () => okStream());
		const finish = await finishOf(f);
		expect(f).toHaveBeenCalledTimes(3);
		expect(finish.reason).toBe("stop");
		expect(finish.providerAttempts?.count).toBe(3);
		expect(finish.providerAttempts?.intervalsMs).toHaveLength(2);
	}, 30_000);

	it("reports every attempt when the SDK gives up", async () => {
		const f = vi.fn(async () => fail503());
		const finish = await finishOf(f);
		expect(finish.reason).toBe("error");
		expect(finish.providerAttempts?.count).toBe(f.mock.calls.length);
		expect(finish.providerAttempts?.count).toBe(6);
	}, 60_000);

	it("summarizes gaps between attempt starts", () => {
		expect(summarizeAttempts([100])).toBeUndefined();
		expect(summarizeAttempts([100, 2100, 6100])).toEqual({
			count: 3,
			intervalsMs: [2000, 4000],
		});
	});
});
