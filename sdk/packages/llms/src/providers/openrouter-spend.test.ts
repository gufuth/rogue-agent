// MOCK-TRANSPORT tests (labeled): real gateway + real OpenRouter provider path
// with a vi.fn() `fetch`. Nothing here contacts openrouter.ai. The usage shape
// is copied from a real OpenRouter final stream chunk recorded by
// verify/live/fault_proxy.mjs (LIVE_APP_TESTS_6, Kimi on AtlasCloud).
import type { AgentModelEvent } from "@cline/shared";
import { describe, expect, it, vi } from "vitest";
import { withStepRawUsage } from "./ai-sdk";
import { createGateway } from "./gateway";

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

const LIVE_KIMI_USAGE = {
	prompt_tokens: 5050,
	completion_tokens: 115,
	total_tokens: 5165,
	cost: 0.002762,
	is_byok: false,
	prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
	cost_details: { upstream_inference_cost: 0.002762 },
	completion_tokens_details: { reasoning_tokens: 66 },
};

function streamWithUsage(usage: Record<string, unknown>) {
	return sse([
		{ choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }] },
		{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
		{ choices: [], usage },
		"DONE",
	]);
}

async function usageFor(modelId: string, usage: Record<string, unknown>) {
	const f = vi.fn(async () => streamWithUsage(usage));
	const gateway = createGateway({
		providerConfigs: [
			{
				providerId: "openrouter",
				apiKey: "test-key-not-real",
				fetch: f as unknown as typeof fetch,
			},
		],
	});
	const out: AgentModelEvent[] = [];
	for await (const e of await gateway.stream({
		providerId: "openrouter",
		modelId,
		messages: [
			{
				id: "u1",
				role: "user",
				content: [{ type: "text", text: "hi" }],
				createdAt: 1,
			},
		],
	}))
		out.push(e);
	const usageEvent = out.find((e) => e.type === "usage");
	return (usageEvent as { usage: Record<string, unknown> } | undefined)?.usage;
}

describe("OpenRouter spend (mocked fetch)", () => {
	it("books the cost OpenRouter returns, not the catalog price", async () => {
		const usage = await usageFor("moonshotai/kimi-k2.5", LIVE_KIMI_USAGE);
		expect(usage?.totalCost).toBe(0.002762);
		expect(usage?.estimatedCost).toBeUndefined();
		// Token counts are kept; reasoning is reported next to output.
		expect(usage?.inputTokens).toBe(5050);
		expect(usage?.outputTokens).toBe(49);
		expect(usage?.reasoningTokenCount).toBe(66);
	});

	it("books a returned cost of 0 as 0 (never re-priced)", async () => {
		const usage = await usageFor("moonshotai/kimi-k2.5", {
			prompt_tokens: 12,
			completion_tokens: 9,
			total_tokens: 21,
			cost: 0,
		});
		expect(usage?.totalCost).toBe(0);
		expect(usage?.estimatedCost).toBeUndefined();
	});

	it("falls back to the price table only when no cost is returned, and marks it estimated", async () => {
		const usage = await usageFor("moonshotai/kimi-k2.5", {
			prompt_tokens: 1_000_000,
			completion_tokens: 1_000_000,
			total_tokens: 2_000_000,
		});
		expect(typeof usage?.totalCost).toBe("number");
		expect(usage?.totalCost).toBeGreaterThan(0);
		expect(usage?.estimatedCost).toBe(usage?.totalCost);
	});

	it("uses the refreshed DeepSeek v3.2 price (0.28 / 0.42 / 0.028 per M) for the fallback", async () => {
		const usage = await usageFor("deepseek/deepseek-v3.2", {
			prompt_tokens: 2_000_000,
			completion_tokens: 1_000_000,
			total_tokens: 3_000_000,
			prompt_tokens_details: { cached_tokens: 1_000_000 },
		});
		// 1M uncached in x 0.28 + 1M cached x 0.028 + 1M out x 0.42
		expect(usage?.totalCost).toBeCloseTo(0.28 + 0.028 + 0.42, 10);
		expect(usage?.estimatedCost).toBeCloseTo(0.728, 10);
	});
});

describe("withStepRawUsage", () => {
	const aggregated = { inputTokens: 10, outputTokens: 5 };
	it("re-attaches a single step's raw usage", () => {
		expect(withStepRawUsage(aggregated, [{ cost: 0.5 }])).toEqual({
			...aggregated,
			raw: { cost: 0.5 },
		});
	});
	it("sums step costs when every step reported one", () => {
		expect(
			withStepRawUsage(aggregated, [{ cost: 0.25 }, { cost: 0.5 }]),
		).toEqual({ ...aggregated, raw: { cost: 0.75 } });
	});
	it("leaves usage alone when a step has no cost", () => {
		expect(withStepRawUsage(aggregated, [{ cost: 0.25 }, {}])).toBe(
			aggregated,
		);
	});
	it("never overrides raw usage that is already present", () => {
		const withRaw = { ...aggregated, raw: { cost: 1 } };
		expect(withStepRawUsage(withRaw, [{ cost: 2 }])).toBe(withRaw);
	});
});
