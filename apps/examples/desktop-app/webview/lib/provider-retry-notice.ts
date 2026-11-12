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
	/** Wave 18: set when the error was a lost connection, not a busy service. */
	cause?: "connection";
};

/** A pending resend as the webview received it, for the live countdown. */
export type ProviderRetryCountdown = {
	wait: ProviderRetryWait;
	/** Date.now() when the notice arrived; the countdown starts here. */
	receivedAt: number;
	/** The static activity label set for this wait (its first frame). */
	label: string;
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

/** Errors that mean the network connection failed (not that the service is busy). */
const CONNECTION_FAILURE =
	/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|fetch failed|socket hang up|connection (?:was )?(?:refused|reset|closed|lost)|network (?:error|is unreachable)|unable to connect|cannot connect/i;

function failedConnection(providerError: unknown): boolean {
	const text =
		typeof providerError === "string"
			? providerError
			: providerError instanceof Error
				? providerError.message
				: "";
	return CONNECTION_FAILURE.test(text);
}

function whatWentWrong(wait: ProviderRetryWait): string {
	return wait.cause === "connection"
		? "The connection failed."
		: "The AI service is busy.";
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
			// Wave 20: the model layer says when the connection itself failed.
			...(record.cause === "connection"
				? { cause: "connection" as const }
				: {}),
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
			...(failedConnection(record.providerError)
				? { cause: "connection" as const }
				: {}),
		};
	}
	return null;
}

function seconds(ms: number): string {
	return `${Math.max(1, Math.round(ms / 1000))} s`;
}

/** Whole seconds left of a wait `elapsedMs` after it was reported, never below 0. */
export function providerRetrySecondsLeft(
	wait: ProviderRetryWait,
	elapsedMs: number,
): number {
	const delayMs = wait.delayMs ?? 0;
	return Math.max(0, Math.ceil((delayMs - Math.max(0, elapsedMs)) / 1000));
}

/**
 * Run strip detail `elapsedMs` after the notice arrived: the seconds count
 * down to 0, then the copy says only "Retrying" (the resend is going out).
 */
export function describeProviderRetryCountdown(
	wait: ProviderRetryWait,
	elapsedMs: number,
): string {
	const count =
		wait.attempt !== undefined && wait.maxAttempts !== undefined
			? ` (attempt ${wait.attempt} of ${wait.maxAttempts})`
			: "";
	const left = providerRetrySecondsLeft(wait, elapsedMs);
	if (left > 0) {
		return `${whatWentWrong(wait)} Waiting ${left} s, then retrying${count}.`;
	}
	return `${whatWentWrong(wait)} Retrying${count}.`;
}

/** Run strip detail while a resend is pending. */
export function describeProviderRetryWait(wait: ProviderRetryWait): string {
	const count =
		wait.attempt !== undefined && wait.maxAttempts !== undefined
			? ` (attempt ${wait.attempt} of ${wait.maxAttempts})`
			: "";
	if (wait.delayMs !== undefined && wait.delayMs > 0) {
		return `${whatWentWrong(wait)} Waiting ${seconds(wait.delayMs)}, then retrying${count}.`;
	}
	return `${whatWentWrong(wait)} Retrying${count}.`;
}
