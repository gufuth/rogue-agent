// LIVE_APP_TESTS_7 new bug 3: in-stream error retries went out ~0.0 s apart.
// Pure tests of the delay and the gate, plus MOCK-TRANSPORT tests (labeled):
// real gateway + real OpenRouter provider with a vi.fn() `fetch`. Nothing here
// contacts openrouter.ai.
import type { AgentModelEvent } from "@cline/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "./gateway";
import {
	createStreamRetryGate,
	retryAfterMsFromError,
	STREAM_RETRY_MAX_DELAY_MS,
	STREAM_RETRY_MAX_RETRY_AFTER_MS,
	setStreamRetrySleepForTests,
	sleepUnlessAborted,
	streamRetryDelayMs,
} from "./stream-retry-backoff";

describe("stream retry delay", () => {
	it("grows exponentially with jitter inside [exp/2, exp]", () => {
		expect(streamRetryDelayMs(1, undefined, () => 0)).toBe(500);
		expect(streamRetryDelayMs(1, undefined, () => 1)).toBe(1_000);
		expect(streamRetryDelayMs(2, undefined, () => 0)).toBe(1_000);
		expect(streamRetryDelayMs(3, undefined, () => 1)).toBe(4_000);
	});

	it("is capped", () => {
		expect(streamRetryDelayMs(20, undefined, () => 1)).toBe(
			STREAM_RETRY_MAX_DELAY_MS,
		);
	});

	it("never waits less than the provider's Retry-After (capped)", () => {
		expect(streamRetryDelayMs(1, 3_000, () => 0)).toBe(3_000);
		expect(streamRetryDelayMs(1, 10 * 60_000, () => 0)).toBe(
			STREAM_RETRY_MAX_RETRY_AFTER_MS,
		);
		// A short Retry-After does not shorten the backoff.
		expect(streamRetryDelayMs(3, 10, () => 0)).toBe(2_000);
	});
});

describe("Retry-After from an error", () => {
	it("reads retry-after-ms, retry-after seconds and an HTTP date", () => {
		expect(
			retryAfterMsFromError({ responseHeaders: { "retry-after-ms": "250" } }),
		).toBe(250);
		expect(
			retryAfterMsFromError({ responseHeaders: { "Retry-After": "3" } }),
		).toBe(3_000);
		const now = Date.parse("2026-10-26T12:00:00Z");
		expect(
			retryAfterMsFromError(
				{ responseHeaders: { "retry-after": "Mon, 26 Oct 2026 12:00:05 GMT" } },
				now,
			),
		).toBe(5_000);
	});

	it("reads OpenRouter metadata.retry_after and looks through cause", () => {
		expect(
			retryAfterMsFromError({
				cause: { data: { error: { metadata: { retry_after: 2 } } } },
			}),
		).toBe(2_000);
	});

	it("returns undefined when nothing says how long to wait", () => {
		expect(retryAfterMsFromError(new Error("boom"))).toBeUndefined();
		expect(retryAfterMsFromError(undefined)).toBeUndefined();
	});
});

describe("stream retry gate", () => {
	it("waits only right after a noted stream error, never on a first call", async () => {
		const sleep = vi.fn(async () => {});
		const gate = createStreamRetryGate({
			maxRetries: 3,
			random: () => 0,
			sleep,
		});
		await gate.beforeAttempt();
		expect(sleep).not.toHaveBeenCalled();
		gate.noteStreamError(new Error("provider failed"));
		await gate.beforeAttempt();
		await gate.beforeAttempt(); // a later step with no new error
		expect(sleep).toHaveBeenCalledTimes(1);
		expect(gate.waitsMs).toEqual([500]);
	});

	it("is bounded by the retry limit", async () => {
		const sleep = vi.fn(async () => {});
		const gate = createStreamRetryGate({ maxRetries: 2, random: () => 0, sleep });
		for (let i = 0; i < 5; i++) {
			gate.noteStreamError(new Error("again"));
			await gate.beforeAttempt();
		}
		expect(gate.waitsMs).toEqual([500, 1_000]);
	});

	it("does not wait after an abort", async () => {
		const sleep = vi.fn(async () => {});
		const gate = createStreamRetryGate({ maxRetries: 3, sleep });
		const abort = new Error("stopped");
		abort.name = "AbortError";
		gate.noteStreamError(abort);
		await gate.beforeAttempt();
		expect(sleep).not.toHaveBeenCalled();
	});

	it("Stop ends the wait early", async () => {
		const controller = new AbortController();
		const started = Date.now();
		const wait = sleepUnlessAborted(60_000, controller.signal);
		controller.abort();
		await expect(wait).rejects.toBeDefined();
		expect(Date.now() - started).toBeLessThan(1_000);
	});
});

// ---- MOCK-TRANSPORT ----

const sse = (chunks: unknown[]) =>
	new Response(
		chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") +
			"data: [DONE]\n\n",
		{ status: 200, headers: { "content-type": "text/event-stream" } },
	);
const chunk = (c: object) => ({
	id: "g",
	object: "chat.completion.chunk",
	created: 1,
	model: "m",
	...c,
});
const okStream = () =>
	sse([
		chunk({
			choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }],
		}),
		chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
	]);
// An upstream failure delivered inside an HTTP 200 stream.
const inStreamError = () =>
	sse([{ error: { code: 502, message: "Upstream error from provider" } }]);

async function run(f: ReturnType<typeof vi.fn>) {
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
		modelId: "moonshotai/kimi-k2.5",
		messages: [
			{
				id: "u",
				role: "user",
				content: [{ type: "text", text: "hi" }],
				createdAt: 1,
			},
		],
	}))
		out.push(e);
	return out;
}

describe("in-stream retries back off (mocked fetch)", () => {
	afterEach(() => setStreamRetrySleepForTests(undefined));

	it("waits before resending after one in-stream error, then recovers", async () => {
		const waits: number[] = [];
		setStreamRetrySleepForTests(async (ms) => {
			waits.push(ms);
		});
		const f = vi
			.fn()
			.mockImplementationOnce(async () => inStreamError())
			.mockImplementation(async () => okStream());
		const out = await run(f);
		expect(f).toHaveBeenCalledTimes(2);
		expect(waits).toHaveLength(1);
		expect(waits[0]).toBeGreaterThanOrEqual(500);
		expect(waits[0]).toBeLessThanOrEqual(1_000);
		const finish = out.find((e) => e.type === "finish") as Extract<
			AgentModelEvent,
			{ type: "finish" }
		>;
		expect(finish.reason).toBe("stop");
	});

	it("when every attempt fails: bounded sends with growing waits between them", async () => {
		const waits: number[] = [];
		setStreamRetrySleepForTests(async (ms) => {
			waits.push(ms);
		});
		const f = vi.fn(async () => inStreamError());
		await run(f);
		// One send plus the SDK's three in-stream retries, as before the fix.
		expect(f).toHaveBeenCalledTimes(4);
		expect(waits).toHaveLength(3);
		expect(waits[0]).toBeGreaterThanOrEqual(500);
		expect(waits[0]).toBeLessThanOrEqual(1_000);
		expect(waits[1]).toBeGreaterThanOrEqual(1_000);
		expect(waits[1]).toBeLessThanOrEqual(2_000);
		expect(waits[2]).toBeGreaterThanOrEqual(2_000);
		expect(waits[2]).toBeLessThanOrEqual(4_000);
	});

	it("a request that succeeds first time never waits", async () => {
		const waits: number[] = [];
		setStreamRetrySleepForTests(async (ms) => {
			waits.push(ms);
		});
		const f = vi.fn(async () => okStream());
		await run(f);
		expect(f).toHaveBeenCalledTimes(1);
		expect(waits).toEqual([]);
	});
});
