import { describe, expect, it } from "vitest";
import {
	describeProviderRetryWait,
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
			"Provider is slow to respond. Waiting 8 s, then retrying (attempt 3 of 6).",
		);
	});

	it("names the attempt when the wait is unknown", () => {
		expect(
			describeProviderRetryWait({
				phase: "started",
				attempt: 3,
				maxAttempts: 6,
			}),
		).toBe("Provider is slow to respond. Retrying (attempt 3 of 6).");
	});

	it("says only Retrying when no number is known", () => {
		expect(describeProviderRetryWait({ phase: "started" })).toBe(
			"Provider is slow to respond. Retrying.",
		);
		expect(describeProviderRetryWait({ phase: "started", delayMs: 812 })).toBe(
			"Provider is slow to respond. Waiting 1 s, then retrying.",
		);
	});
});
