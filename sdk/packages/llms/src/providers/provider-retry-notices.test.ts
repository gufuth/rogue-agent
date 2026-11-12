// Live retry notices while the AI SDK waits to resend a failed request.
// Pure tests of the delay mirror and the notifier, plus MOCK-TRANSPORT tests
// (labeled): real gateway + real OpenRouter provider + the real AI SDK retry
// loop with a vi.fn() `fetch` and fake timers. Nothing here contacts
// openrouter.ai. The mock-transport tests pin the mirror to the SDK: the
// reported wait must equal the real gap between two sends.
import { APICallError } from "@ai-sdk/provider";
import type { AgentModelEvent, ProviderRetryNotice } from "@cline/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "./gateway";
import {
	createProviderRetryNotifier,
	isSdkRetryableRequestError,
	sdkRequestRetryDelayMs,
} from "./provider-retry-notices";

const apiError = (
	statusCode: number,
	headers?: Record<string, string>,
): APICallError =>
	new APICallError({
		message: `HTTP ${statusCode}`,
		url: "https://example.invalid",
		requestBodyValues: {},
		statusCode,
		responseHeaders: headers,
	});

describe("SDK request retry delay mirror", () => {
	it("doubles from 2 s: 2, 4, 8, 16, 32", () => {
		const e = apiError(503);
		expect([1, 2, 3, 4, 5].map((n) => sdkRequestRetryDelayMs(e, n))).toEqual([
			2_000, 4_000, 8_000, 16_000, 32_000,
		]);
	});

	it("uses the provider's retry-after when it is short", () => {
		expect(
			sdkRequestRetryDelayMs(apiError(429, { "retry-after": "3" }), 1),
		).toBe(3_000);
		expect(
			sdkRequestRetryDelayMs(apiError(429, { "retry-after-ms": "750" }), 4),
		).toBe(750);
	});

	it("ignores a retry-after of a minute or more when backoff is shorter", () => {
		expect(
			sdkRequestRetryDelayMs(apiError(429, { "retry-after": "120" }), 1),
		).toBe(2_000);
	});
});

describe("retryable request errors", () => {
	it("follows the SDK's isRetryable flag", () => {
		expect(isSdkRetryableRequestError(apiError(503))).toBe(true);
		expect(isSdkRetryableRequestError(apiError(429))).toBe(true);
		expect(isSdkRetryableRequestError(apiError(401))).toBe(false);
		expect(isSdkRetryableRequestError(new Error("boom"))).toBe(false);
		expect(isSdkRetryableRequestError("503")).toBe(false);
	});
});

// Wave 20: a cut connection reaches the notice as a cause, so the app can say
// "The connection failed" instead of "The AI service is busy".
const connectionError = (code: string): APICallError =>
	new APICallError({
		message: `Cannot connect to API: ${code}`,
		cause: Object.assign(new Error(code), { code }),
		url: "https://example.invalid",
		requestBodyValues: {},
		isRetryable: true,
	});

describe("wave 20: the retry notice names a lost connection", () => {
	it.each(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"])(
		"%s carries cause: connection",
		async (code) => {
			const notices: ProviderRetryNotice[] = [];
			const notifier = createProviderRetryNotifier({
				maxRetries: 5,
				notify: (n) => notices.push(n),
			});
			await expect(
				notifier.send(async () => {
					throw connectionError(code);
				}),
			).rejects.toThrow();
			expect(notices).toEqual([
				{
					phase: "waiting",
					attempt: 2,
					maxAttempts: 6,
					delayMs: 2_000,
					cause: "connection",
				},
			]);
		},
	);

	it("a plain 'fetch failed' error with no code still counts", async () => {
		const notices: ProviderRetryNotice[] = [];
		const notifier = createProviderRetryNotifier({
			maxRetries: 5,
			notify: (n) => notices.push(n),
		});
		await expect(
			notifier.send(async () => {
				throw new APICallError({
					message: "fetch failed",
					url: "https://example.invalid",
					requestBodyValues: {},
					isRetryable: true,
				});
			}),
		).rejects.toThrow();
		expect(notices[0]?.cause).toBe("connection");
	});

	it.each([429, 500, 502, 503, 529])(
		"HTTP %s carries no cause (the service answered)",
		async (status) => {
			const notices: ProviderRetryNotice[] = [];
			const notifier = createProviderRetryNotifier({
				maxRetries: 5,
				notify: (n) => notices.push(n),
			});
			await expect(
				notifier.send(async () => {
					throw apiError(status);
				}),
			).rejects.toThrow();
			expect(notices).toHaveLength(1);
			expect(notices[0]).not.toHaveProperty("cause");
		},
	);

	it("an overloaded answer whose text mentions a network word is still 'busy'", async () => {
		const notices: ProviderRetryNotice[] = [];
		const notifier = createProviderRetryNotifier({
			maxRetries: 5,
			notify: (n) => notices.push(n),
		});
		await expect(
			notifier.send(async () => {
				throw new APICallError({
					message: "Overloaded: upstream connection reset",
					url: "https://example.invalid",
					requestBodyValues: {},
					statusCode: 529,
					isRetryable: true,
				});
			}),
		).rejects.toThrow();
		expect(notices[0]).not.toHaveProperty("cause");
	});
});

describe("provider retry notifier", () => {
	it("reports the next send, the chain total and the wait, then recovery", async () => {
		const notices: ProviderRetryNotice[] = [];
		const notifier = createProviderRetryNotifier({
			maxRetries: 5,
			notify: (n) => notices.push(n),
		});
		await expect(
			notifier.send(async () => {
				throw apiError(503);
			}),
		).rejects.toThrow();
		await expect(
			notifier.send(async () => {
				throw apiError(503);
			}),
		).rejects.toThrow();
		await expect(notifier.send(async () => "ok")).resolves.toBe("ok");
		expect(notices).toEqual([
			{ phase: "waiting", attempt: 2, maxAttempts: 6, delayMs: 2_000 },
			{ phase: "waiting", attempt: 3, maxAttempts: 6, delayMs: 4_000 },
			{ phase: "recovered" },
		]);
	});

	it("says nothing when the error will not be retried", async () => {
		const notices: ProviderRetryNotice[] = [];
		const notifier = createProviderRetryNotifier({
			maxRetries: 5,
			notify: (n) => notices.push(n),
		});
		await expect(
			notifier.send(async () => {
				throw apiError(401);
			}),
		).rejects.toThrow();
		await expect(notifier.send(async () => "ok")).resolves.toBe("ok");
		expect(notices).toEqual([]);
	});

	it("says nothing after the last allowed send fails", async () => {
		const notices: ProviderRetryNotice[] = [];
		const notifier = createProviderRetryNotifier({
			maxRetries: 1,
			notify: (n) => notices.push(n),
		});
		for (let i = 0; i < 2; i++) {
			await expect(
				notifier.send(async () => {
					throw apiError(503);
				}),
			).rejects.toThrow();
		}
		expect(notices).toEqual([
			{ phase: "waiting", attempt: 2, maxAttempts: 2, delayMs: 2_000 },
		]);
	});

	it("says nothing after Stop", async () => {
		const notices: ProviderRetryNotice[] = [];
		const notifier = createProviderRetryNotifier({
			maxRetries: 5,
			notify: (n) => notices.push(n),
		});
		const controller = new AbortController();
		controller.abort();
		await expect(
			notifier.send(async () => {
				throw apiError(503);
			}, controller.signal),
		).rejects.toThrow();
		expect(notices).toEqual([]);
	});

	it("a stream retry wait carries only the exact wait, and resets the chain", async () => {
		const notices: ProviderRetryNotice[] = [];
		const notifier = createProviderRetryNotifier({
			maxRetries: 5,
			notify: (n) => notices.push(n),
		});
		notifier.noteStreamRetryWait(812);
		await notifier.send(async () => "ok");
		expect(notices).toEqual([
			{ phase: "waiting", delayMs: 812 },
			{ phase: "recovered" },
		]);
	});

	it("a throwing host callback never breaks the send", async () => {
		const notifier = createProviderRetryNotifier({
			maxRetries: 5,
			notify: () => {
				throw new Error("host bug");
			},
		});
		await expect(
			notifier.send(async () => {
				throw apiError(503);
			}),
		).rejects.toThrow("HTTP 503");
	});
});

// ---- MOCK-TRANSPORT ----

const sse = (chunks: unknown[]) =>
	new Response(
		chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") +
			"data: [DONE]\n\n",
		{ status: 200, headers: { "content-type": "text/event-stream" } },
	);
const okStream = () =>
	sse([
		{
			id: "g",
			object: "chat.completion.chunk",
			created: 1,
			model: "m",
			choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }],
		},
		{
			id: "g",
			object: "chat.completion.chunk",
			created: 1,
			model: "m",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
		},
	]);
const unavailable = () =>
	new Response(
		JSON.stringify({ error: { message: "overloaded", code: 503 } }),
		{
			status: 503,
			headers: { "content-type": "application/json" },
		},
	);

async function run(
	f: ReturnType<typeof vi.fn>,
	onProviderRetry: (notice: ProviderRetryNotice) => void,
) {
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
		onProviderRetry,
	}))
		out.push(e);
	return out;
}

async function runWithFakeTime(
	f: ReturnType<typeof vi.fn>,
	onProviderRetry: (notice: ProviderRetryNotice) => void,
) {
	let done = false;
	const result = run(f, onProviderRetry).finally(() => {
		done = true;
	});
	// Fake setTimeout/Date only; real macrotasks let module loading and the
	// mocked body stream progress. Bounded by real time, not fake time.
	const realStart = performance.now();
	while (!done && performance.now() - realStart < 20_000) {
		await vi.advanceTimersByTimeAsync(250);
		await new Promise((resolve) => setImmediate(resolve));
	}
	return await result;
}

describe("request-start retries are announced live (mocked fetch)", () => {
	afterEach(() => vi.useRealTimers());

	it("names each resend before it goes out, with the SDK's real wait", {
		timeout: 30_000,
	}, async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const sendAt: number[] = [];
		const events: Array<{ at: number; notice: ProviderRetryNotice }> = [];
		const f = vi.fn(async () => {
			sendAt.push(Date.now());
			return sendAt.length <= 2 ? unavailable() : okStream();
		});
		const out = await runWithFakeTime(f, (notice) =>
			events.push({ at: Date.now(), notice }),
		);
		expect(f).toHaveBeenCalledTimes(3);
		expect(events.map((e) => e.notice)).toEqual([
			{ phase: "waiting", attempt: 2, maxAttempts: 6, delayMs: 2_000 },
			{ phase: "waiting", attempt: 3, maxAttempts: 6, delayMs: 4_000 },
			{ phase: "recovered" },
		]);
		// Each notice lands while the SDK waits, and its wait is the real gap.
		expect(events[0]?.at).toBe(sendAt[0]);
		expect((sendAt[1] ?? 0) - (sendAt[0] ?? 0)).toBe(2_000);
		expect((sendAt[2] ?? 0) - (sendAt[1] ?? 0)).toBe(4_000);
		const finish = out.find((e) => e.type === "finish") as Extract<
			AgentModelEvent,
			{ type: "finish" }
		>;
		expect(finish.reason).toBe("stop");
	});

	it("when every send fails: attempts 2 to 6 announced, no seventh", {
		timeout: 30_000,
	}, async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const sendAt: number[] = [];
		const notices: ProviderRetryNotice[] = [];
		const f = vi.fn(async () => {
			sendAt.push(Date.now());
			return unavailable();
		});
		const out = await runWithFakeTime(f, (n) => notices.push(n));
		expect(f).toHaveBeenCalledTimes(6);
		expect(notices.map((n) => n.attempt)).toEqual([2, 3, 4, 5, 6]);
		expect(notices.every((n) => n.maxAttempts === 6)).toBe(true);
		const gaps = sendAt.slice(1).map((t, i) => t - (sendAt[i] ?? 0));
		expect(gaps).toEqual(notices.map((n) => n.delayMs));
		expect(gaps).toEqual([2_000, 4_000, 8_000, 16_000, 32_000]);
		const finish = out.find((e) => e.type === "finish") as Extract<
			AgentModelEvent,
			{ type: "finish" }
		>;
		expect(finish.reason).toBe("error");
	});

	it("a request that succeeds first time says nothing", async () => {
		const notices: ProviderRetryNotice[] = [];
		await run(
			vi.fn(async () => okStream()),
			(n) => notices.push(n),
		);
		expect(notices).toEqual([]);
	});
});
