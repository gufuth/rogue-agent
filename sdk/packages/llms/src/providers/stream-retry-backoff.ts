/**
 * Rogue Agent: backoff between in-stream retries (LIVE_APP_TESTS_7 new bug 3).
 *
 * The AI SDK resends a model step on its own when the provider sends an error
 * part after the stream started (`streamRetries`), but it resends at once:
 * when every attempt failed, 4 sends went out about 0.0 s apart. Request-start
 * retries (`maxRetries`) already back off and honor Retry-After; these did not.
 *
 * How it works: `onError` records the stream error on a per-request gate. The
 * gate sits in a model wrapper, so the wait happens only when the SDK really
 * calls the model again; a final error that is not retried waits for nothing.
 * The wait is exponential with jitter, at least the provider's Retry-After
 * (capped), ends early on Stop, and is applied at most `maxRetries` times, so
 * the SDK's own retry limit still bounds the number of sends.
 */
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { wrapLanguageModel } from "ai";

export const STREAM_RETRY_BASE_DELAY_MS = 1_000;
/** Ceiling for the exponential part. */
export const STREAM_RETRY_MAX_DELAY_MS = 15_000;
/** Longest Retry-After this layer will sit through between two sends. */
export const STREAM_RETRY_MAX_RETRY_AFTER_MS = 30_000;

type HeaderBag = Record<string, unknown> | Headers | undefined;

function headerValue(headers: HeaderBag, name: string): string | undefined {
	if (!headers) return undefined;
	if (typeof (headers as Headers).get === "function") {
		const value = (headers as Headers).get(name);
		return value ?? undefined;
	}
	for (const [key, value] of Object.entries(
		headers as Record<string, unknown>,
	)) {
		if (key.toLowerCase() === name && typeof value === "string") return value;
		if (key.toLowerCase() === name && typeof value === "number")
			return String(value);
	}
	return undefined;
}

function parseRetryAfter(
	value: string | undefined,
	now: number,
	unitMs: number,
): number | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	const n = Number(trimmed);
	if (Number.isFinite(n)) return n >= 0 ? n * unitMs : undefined;
	if (unitMs !== 1_000) return undefined;
	const at = Date.parse(trimmed);
	return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/**
 * The provider's requested wait, in ms, from `retry-after-ms` / `retry-after`
 * response headers or an OpenRouter-style `metadata.retry_after` (seconds),
 * looking through `cause` a few levels deep. Undefined when none is given.
 */
export function retryAfterMsFromError(
	error: unknown,
	now: number = Date.now(),
): number | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current; depth++) {
		if (typeof current !== "object") break;
		const record = current as Record<string, unknown>;
		const headers = (record.responseHeaders ?? record.headers) as HeaderBag;
		const ms =
			parseRetryAfter(headerValue(headers, "retry-after-ms"), now, 1) ??
			parseRetryAfter(headerValue(headers, "retry-after"), now, 1_000);
		if (ms !== undefined) return ms;
		const data = (record.data ?? record.error) as
			| Record<string, unknown>
			| undefined;
		const metadata = ((data?.error as Record<string, unknown> | undefined)
			?.metadata ??
			data?.metadata ??
			record.metadata) as Record<string, unknown> | undefined;
		const fromMetadata = metadata?.retry_after ?? metadata?.retryAfter;
		if (typeof fromMetadata === "number" || typeof fromMetadata === "string") {
			const parsed = parseRetryAfter(String(fromMetadata), now, 1_000);
			if (parsed !== undefined) return parsed;
		}
		current = record.cause;
	}
	return undefined;
}

/**
 * Wait before in-stream retry number `retry` (1-based): base x 2^(retry-1),
 * capped, with "equal jitter" (half fixed, half random), and never shorter
 * than the provider's Retry-After (itself capped).
 */
export function streamRetryDelayMs(
	retry: number,
	retryAfterMs?: number,
	random: () => number = Math.random,
): number {
	const n = Math.max(1, Math.floor(retry));
	const exp = Math.min(
		STREAM_RETRY_MAX_DELAY_MS,
		STREAM_RETRY_BASE_DELAY_MS * 2 ** (n - 1),
	);
	const r = Math.min(1, Math.max(0, random()));
	const jittered = exp / 2 + r * (exp / 2);
	const floor =
		retryAfterMs !== undefined && Number.isFinite(retryAfterMs)
			? Math.min(Math.max(0, retryAfterMs), STREAM_RETRY_MAX_RETRY_AFTER_MS)
			: 0;
	return Math.round(Math.max(jittered, floor));
}

function abortError(signal: AbortSignal): unknown {
	if (signal.reason !== undefined) return signal.reason;
	const error = new Error("The operation was aborted.");
	error.name = "AbortError";
	return error;
}

/** setTimeout that rejects as soon as `signal` aborts. */
export function sleepUnlessAborted(
	ms: number,
	signal?: AbortSignal,
): Promise<void> {
	if (signal?.aborted) return Promise.reject(abortError(signal));
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer);
			reject(abortError(signal as AbortSignal));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function isAbortLike(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "AbortError" || error.name === "TimeoutError")
	);
}

let sleepOverride:
	| ((ms: number, signal?: AbortSignal) => Promise<void>)
	| undefined;
/**
 * Tests only: replace the real wait for every gate created afterwards
 * (undefined restores it). Lets mocked-fetch suites that fail every attempt
 * run without real seconds of backoff.
 */
export function setStreamRetrySleepForTests(
	sleep: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined,
): void {
	sleepOverride = sleep;
}

export type StreamRetryGate = {
	/** Called from `onError` with every stream error the SDK reports. */
	noteStreamError(error: unknown): void;
	/** Called before each model call; waits only right after a noted error. */
	beforeAttempt(signal?: AbortSignal): Promise<void>;
	/** Waits applied so far (for tests and logs). */
	readonly waitsMs: readonly number[];
};

export function createStreamRetryGate(options: {
	/** The SDK's `streamRetries`: no more waits than retries it can make. */
	maxRetries: number;
	random?: () => number;
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
	now?: () => number;
	/** Called with the exact wait just before the gate sleeps. */
	onWait?: (delayMs: number) => void;
}): StreamRetryGate {
	const sleep = options.sleep ?? sleepOverride ?? sleepUnlessAborted;
	const now = options.now ?? Date.now;
	let pending: { error: unknown } | undefined;
	let retries = 0;
	const waitsMs: number[] = [];
	return {
		noteStreamError(error) {
			pending = { error };
		},
		async beforeAttempt(signal) {
			const noted = pending;
			pending = undefined;
			if (!noted || isAbortLike(noted.error)) return;
			if (retries >= options.maxRetries) return;
			retries += 1;
			const delay = streamRetryDelayMs(
				retries,
				retryAfterMsFromError(noted.error, now()),
				options.random,
			);
			waitsMs.push(delay);
			options.onWait?.(delay);
			await sleep(delay, signal);
		},
		waitsMs,
	};
}

/** Model wrapper that applies the gate before every model call. */
export function withStreamRetryBackoff(
	model: unknown,
	gate: Pick<StreamRetryGate, "beforeAttempt">,
	signal?: AbortSignal,
): unknown {
	return wrapLanguageModel({
		model: model as LanguageModelV4,
		middleware: {
			specificationVersion: "v4",
			wrapStream: async ({ doStream }) => {
				await gate.beforeAttempt(signal);
				return doStream();
			},
		},
	});
}
