import { describe, expect, it } from "vitest";
import {
	describeProviderRetryCountdown,
	describeProviderRetryWait,
	providerRetrySecondsLeft,
	readProviderRetryWait,
} from "./provider-retry-notice";

describe("readProviderRetryWait", () => {
	it("reads the model layer's resend wait with its real numbers", () => {
		expect(
			readProviderRetryWait({
				kind: "provider_retry_wait",
				phase: "started",
				attempt: 3,
				maxAttempts: 6,
				delayMs: 4000,
			}),
		).toEqual({ phase: "started", attempt: 3, maxAttempts: 6, delayMs: 4000 });
	});

	it("reads the end of a wait", () => {
		expect(
			readProviderRetryWait({ kind: "provider_retry_wait", phase: "finished" }),
		).toEqual({ phase: "finished" });
	});

	it("keeps a stream retry's wait without inventing a count", () => {
		expect(
			readProviderRetryWait({
				kind: "provider_retry_wait",
				phase: "started",
				delayMs: 812,
			}),
		).toEqual({ phase: "started", delayMs: 812 });
	});

	it("drops a count that is missing half or does not add up", () => {
		expect(
			readProviderRetryWait({
				kind: "provider_retry_wait",
				phase: "started",
				attempt: 3,
			}),
		).toEqual({ phase: "started" });
		expect(
			readProviderRetryWait({
				kind: "provider_retry_wait",
				phase: "started",
				attempt: 7,
				maxAttempts: 6,
			}),
		).toEqual({ phase: "started" });
	});

	it("turns the agent loop's retry number into a send number", () => {
		expect(
			readProviderRetryWait({
				kind: "provider_error_retry",
				reason: "provider_error_retry",
				phase: "started",
				attempt: 1,
				maxRetries: 3,
				delayMs: 1000,
			}),
		).toEqual({ phase: "started", attempt: 2, maxAttempts: 4, delayMs: 1000 });
	});

	it("ignores other notices", () => {
		expect(
			readProviderRetryWait({ kind: "provider_request_retries", attempts: 3 }),
		).toBeNull();
		expect(readProviderRetryWait(undefined)).toBeNull();
		expect(readProviderRetryWait("provider_retry_wait")).toBeNull();
	});
});

describe("describeProviderRetryWait", () => {
	it("names the attempt and the wait", () => {
		expect(
			describeProviderRetryWait({
				phase: "started",
				attempt: 3,
				maxAttempts: 6,
				delayMs: 8000,
			}),
		).toBe(
			"The AI service is busy. Waiting 8 s, then retrying (attempt 3 of 6).",
		);
	});

	it("names the attempt when the wait is unknown", () => {
		expect(
			describeProviderRetryWait({
				phase: "started",
				attempt: 3,
				maxAttempts: 6,
			}),
		).toBe("The AI service is busy. Retrying (attempt 3 of 6).");
	});

	it("says only Retrying when no number is known", () => {
		expect(describeProviderRetryWait({ phase: "started" })).toBe(
			"The AI service is busy. Retrying.",
		);
		expect(describeProviderRetryWait({ phase: "started", delayMs: 812 })).toBe(
			"The AI service is busy. Waiting 1 s, then retrying.",
		);
	});
});

describe("describeProviderRetryCountdown", () => {
	const wait = {
		phase: "started" as const,
		attempt: 4,
		maxAttempts: 6,
		delayMs: 8000,
	};

	it("counts whole seconds down from the receive time", () => {
		expect(describeProviderRetryCountdown(wait, 0)).toBe(
			"The AI service is busy. Waiting 8 s, then retrying (attempt 4 of 6).",
		);
		expect(providerRetrySecondsLeft(wait, 999)).toBe(8);
		expect(providerRetrySecondsLeft(wait, 1000)).toBe(7);
		expect(describeProviderRetryCountdown(wait, 7001)).toContain("Waiting 1 s");
	});

	it("never goes below 0 and then says only Retrying", () => {
		expect(providerRetrySecondsLeft(wait, 8000)).toBe(0);
		expect(providerRetrySecondsLeft(wait, 60_000)).toBe(0);
		expect(describeProviderRetryCountdown(wait, 60_000)).toBe(
			"The AI service is busy. Retrying (attempt 4 of 6).",
		);
	});

	it("matches the static copy at the start and without a wait", () => {
		expect(describeProviderRetryCountdown(wait, 0)).toBe(
			describeProviderRetryWait(wait),
		);
		expect(describeProviderRetryCountdown({ phase: "started" }, 0)).toBe(
			"The AI service is busy. Retrying.",
		);
		expect(providerRetrySecondsLeft(wait, -500)).toBe(8);
	});
});

describe("wave 18: a lost connection is not called a busy service", () => {
	const retry = (providerError: unknown) =>
		readProviderRetryWait({
			kind: "provider_error_retry",
			phase: "started",
			attempt: 1,
			maxRetries: 3,
			delayMs: 4000,
			providerError,
		});

	it.each([
		"connect ECONNREFUSED 127.0.0.1:443",
		"read ECONNRESET",
		"fetch failed",
		"getaddrinfo ENOTFOUND openrouter.ai",
		"Cannot connect to API: socket hang up",
	])("says the connection failed for: %s", (providerError) => {
		const wait = retry(providerError);
		expect(wait).not.toBeNull();
		expect(describeProviderRetryWait(wait!)).toBe(
			"The connection failed. Waiting 4 s, then retrying (attempt 2 of 4).",
		);
		expect(describeProviderRetryCountdown(wait!, 0)).toBe(
			"The connection failed. Waiting 4 s, then retrying (attempt 2 of 4).",
		);
		expect(describeProviderRetryCountdown(wait!, 60_000)).toBe(
			"The connection failed. Retrying (attempt 2 of 4).",
		);
	});

	it.each([
		"503 Service Unavailable",
		"429 rate limit exceeded",
		undefined,
	])("still says busy for: %s", (providerError) => {
		expect(describeProviderRetryWait(retry(providerError)!)).toBe(
			"The AI service is busy. Waiting 4 s, then retrying (attempt 2 of 4).",
		);
	});
});

describe("wave 20: the model layer's own resends name a lost connection", () => {
	it("reads cause: connection from a provider_retry_wait notice", () => {
		expect(
			readProviderRetryWait({
				kind: "provider_retry_wait",
				phase: "started",
				attempt: 2,
				maxAttempts: 6,
				delayMs: 2000,
				cause: "connection",
			}),
		).toEqual({
			phase: "started",
			attempt: 2,
			maxAttempts: 6,
			delayMs: 2000,
			cause: "connection",
		});
	});

	it("says 'The connection failed' for that cause, in both wordings", () => {
		const wait = readProviderRetryWait({
			kind: "provider_retry_wait",
			phase: "started",
			attempt: 2,
			maxAttempts: 6,
			delayMs: 4000,
			cause: "connection",
		});
		if (!wait) throw new Error("no wait");
		expect(describeProviderRetryWait(wait)).toBe(
			"The connection failed. Waiting 4 s, then retrying (attempt 2 of 6).",
		);
		expect(describeProviderRetryCountdown(wait, 0)).toContain(
			"The connection failed.",
		);
	});

	it("still says 'busy' with no cause (429, 5xx, overloaded) or an unknown one", () => {
		for (const cause of [undefined, "overloaded", 5, null]) {
			const wait = readProviderRetryWait({
				kind: "provider_retry_wait",
				phase: "started",
				delayMs: 2000,
				cause,
			});
			if (!wait) throw new Error("no wait");
			expect(wait).not.toHaveProperty("cause");
			expect(describeProviderRetryWait(wait)).toContain(
				"The AI service is busy.",
			);
		}
	});
});
