/**
 * Rogue Agent: live notices while the model layer waits to resend a request.
 *
 * When a provider answers a request with a retryable error (503, 429), the AI
 * SDK resends it on its own (`maxRetries`) with waits of 2, 4, 8, 16, 32 s and
 * gives the caller no callback. The host only learned about those resends
 * after the turn ended (`providerAttempts` on `finish`), so the app said
 * "Thinking" for a minute while nothing was being thought.
 *
 * This model wrapper sees every send. When a send throws an error the SDK
 * will resend after, it reports the number of the next send, the chain's
 * total and the SDK's wait; when a later send goes through it reports
 * "recovered". The SDK decides the resend from the same facts this layer
 * checks (`isRetryable` on an APICallError or GatewayError, retries left), and
 * the wait mirrors its formula, pinned by tests against the SDK constants.
 */
import { GatewayError } from "@ai-sdk/gateway";
import { APICallError, type LanguageModelV4 } from "@ai-sdk/provider";
import type { ProviderRetryNotice } from "@cline/shared";
import { wrapLanguageModel } from "ai";

/** The AI SDK's request-start backoff (`retryWithExponentialBackoff`). */
export const SDK_RETRY_INITIAL_DELAY_MS = 2_000;
export const SDK_RETRY_BACKOFF_FACTOR = 2;

/** True when the AI SDK's request-start retry would resend after `error`. */
export function isSdkRetryableRequestError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	if (APICallError.isInstance(error)) return error.isRetryable === true;
	if (GatewayError.isInstance(error)) return error.isRetryable === true;
	return false;
}

/** Network-level failures: the request never got an answer. */
const CONNECTION_CODE =
	/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|UND_ERR_(?:CONNECT_TIMEOUT|SOCKET)|socket hang up/i;

/**
 * True when the error is a lost connection, not an answer from the service.
 * The AI SDK turns a failed `fetch` into an APICallError with no status code
 * (message "Cannot connect to API: ..." or "fetch failed") and the network
 * error as `cause`. An error that carries an HTTP status is never one: the
 * service answered, however its text reads.
 */
export function isConnectionFailure(error: unknown): boolean {
	if (!APICallError.isInstance(error)) return false;
	if (typeof error.statusCode === "number") return false;
	const cause = (error as { cause?: { code?: unknown; message?: unknown } })
		.cause;
	const code = typeof cause?.code === "string" ? cause.code : "";
	const causeMessage = typeof cause?.message === "string" ? cause.message : "";
	return (
		/cannot connect to api|fetch failed|failed to fetch/i.test(error.message) ||
		CONNECTION_CODE.test(code) ||
		CONNECTION_CODE.test(causeMessage)
	);
}

function retryAfterHeaders(error: unknown): Record<string, string> | undefined {
	if (APICallError.isInstance(error)) return error.responseHeaders;
	const cause = (error as { cause?: unknown } | undefined)?.cause;
	if (APICallError.isInstance(cause)) return cause.responseHeaders;
	return undefined;
}

/**
 * The wait the AI SDK applies before resending after failed send number
 * `failure` (1-based) of a chain: the provider's `retry-after-ms` /
 * `retry-after` when it is under 60 s (or under the backoff), otherwise
 * 2 s x 2^(failure-1). Mirrors `getRetryDelayInMs` in `ai`.
 */
export function sdkRequestRetryDelayMs(
	error: unknown,
	failure: number,
	now: number = Date.now(),
): number {
	const exponential =
		SDK_RETRY_INITIAL_DELAY_MS *
		SDK_RETRY_BACKOFF_FACTOR ** (Math.max(1, Math.floor(failure)) - 1);
	const headers = retryAfterHeaders(error);
	if (!headers) return exponential;
	let ms: number | undefined;
	const retryAfterMs = headers["retry-after-ms"];
	if (retryAfterMs) {
		const parsed = Number.parseFloat(retryAfterMs);
		if (!Number.isNaN(parsed)) ms = parsed;
	}
	const retryAfter = headers["retry-after"];
	if (retryAfter && ms === undefined) {
		const seconds = Number.parseFloat(retryAfter);
		ms = Number.isNaN(seconds) ? Date.parse(retryAfter) - now : seconds * 1_000;
	}
	if (
		ms !== undefined &&
		!Number.isNaN(ms) &&
		ms >= 0 &&
		(ms < 60_000 || ms < exponential)
	) {
		return ms;
	}
	return exponential;
}

export type ProviderRetryNotifier = {
	/** Runs one send; reports a coming resend when it fails retryably. */
	send<T>(doStream: () => PromiseLike<T>, signal?: AbortSignal): Promise<T>;
	/** The stream-retry gate is about to wait `delayMs` before a resend. */
	noteStreamRetryWait(delayMs: number): void;
};

/**
 * Tracks one request's sends. `maxRetries` is the `maxRetries` passed to the
 * SDK; a chain is the sends between two successes, which is what the SDK's
 * retry budget counts. A stream retry starts a new chain whose total this
 * layer cannot know in advance, so its notice carries the wait only.
 */
export function createProviderRetryNotifier(options: {
	maxRetries: number;
	notify?: (notice: ProviderRetryNotice) => void;
	now?: () => number;
}): ProviderRetryNotifier {
	const now = options.now ?? Date.now;
	let chainFailures = 0;
	let waiting = false;
	const notify = (notice: ProviderRetryNotice) => {
		if (!options.notify) return;
		try {
			options.notify(notice);
		} catch {
			// A host callback must never break the model call.
		}
	};
	return {
		async send(doStream, signal) {
			try {
				const result = await doStream();
				chainFailures = 0;
				if (waiting) {
					waiting = false;
					notify({ phase: "recovered" });
				}
				return result;
			} catch (error) {
				chainFailures += 1;
				if (
					!signal?.aborted &&
					isSdkRetryableRequestError(error) &&
					chainFailures <= options.maxRetries
				) {
					waiting = true;
					notify({
						phase: "waiting",
						attempt: chainFailures + 1,
						maxAttempts: options.maxRetries + 1,
						delayMs: sdkRequestRetryDelayMs(error, chainFailures, now()),
						...(isConnectionFailure(error)
							? { cause: "connection" as const }
							: {}),
					});
				}
				throw error;
			}
		},
		noteStreamRetryWait(delayMs) {
			chainFailures = 0;
			waiting = true;
			notify({ phase: "waiting", delayMs });
		},
	};
}

/** Model wrapper that runs every send through the notifier. */
export function withProviderRetryNotices(
	model: unknown,
	notifier: Pick<ProviderRetryNotifier, "send">,
	signal?: AbortSignal,
): unknown {
	return wrapLanguageModel({
		model: model as LanguageModelV4,
		middleware: {
			specificationVersion: "v4",
			wrapStream: async ({ doStream }) => notifier.send(doStream, signal),
		},
	});
}
