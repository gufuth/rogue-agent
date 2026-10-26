/**
 * Live "the provider failed, we are resending" notices from the runtime.
 *
 * Two runtime notices name a resend while it is pending:
 * - `provider_retry_wait`: the model layer's own resends (the AI SDK's
 *   request-start retries after a 503 or 429, and its in-stream retries).
 *   `phase: "started"` while it waits, `"finished"` once a resend went through.
 * - `provider_error_retry`: the agent loop re-running a failed turn. Its
 *   `attempt` counts retries, so the send number is one more.
 *
 * Only numbers the runtime sent are shown; with none, the copy says "Retrying".
 */

export type ProviderRetryWait = {
	phase: "started" | "finished";
	/** Number of the send about to go out (2 = first resend). */
	attempt?: number;
	/** Total sends allowed, the first included. */
	maxAttempts?: number;
	/** Wait before that send, in ms. */
	delayMs?: number;
};

function positiveInteger(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value > 0
		? value
		: undefined;
}

function nonNegativeNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;
}

/** The retry notice in a core log chunk's metadata, or null. */
export function readProviderRetryWait(
	metadata: unknown,
): ProviderRetryWait | null {
	if (!metadata || typeof metadata !== "object") return null;
	const record = metadata as Record<string, unknown>;
	if (record.kind === "provider_retry_wait") {
		const phase = record.phase === "finished" ? "finished" : "started";
		if (phase === "finished") return { phase };
		const attempt = positiveInteger(record.attempt);
		const maxAttempts = positiveInteger(record.maxAttempts);
		const delayMs = nonNegativeNumber(record.delayMs);
		return {
			phase,
			// A count is shown only as a pair, and only when it makes sense.
			...(attempt !== undefined &&
			maxAttempts !== undefined &&
			attempt <= maxAttempts
				? { attempt, maxAttempts }
				: {}),
			...(delayMs !== undefined ? { delayMs } : {}),
		};
	}
	if (record.kind === "provider_error_retry") {
		const retry = positiveInteger(record.attempt);
		const maxRetries = positiveInteger(record.maxRetries);
		const delayMs = nonNegativeNumber(record.delayMs);
		return {
			phase: "started",
			...(retry !== undefined && maxRetries !== undefined && retry <= maxRetries
				? { attempt: retry + 1, maxAttempts: maxRetries + 1 }
				: {}),
			...(delayMs !== undefined ? { delayMs } : {}),
		};
	}
	return null;
}

function seconds(ms: number): string {
	return `${Math.max(1, Math.round(ms / 1000))} s`;
}

/** Run strip detail while a resend is pending. */
export function describeProviderRetryWait(wait: ProviderRetryWait): string {
	const count =
		wait.attempt !== undefined && wait.maxAttempts !== undefined
			? ` (attempt ${wait.attempt} of ${wait.maxAttempts})`
			: "";
	if (wait.delayMs !== undefined && wait.delayMs > 0) {
		return `Provider is slow to respond. Waiting ${seconds(wait.delayMs)}, then retrying${count}.`;
	}
	return `Provider is slow to respond. Retrying${count}.`;
}
