/**
 * Provider signals the runtime reports as status notices (chat_core_log
 * metadata): how many times the model layer sent a request (the AI SDK's own
 * retries, otherwise invisible) and a provider content filter on a turn that
 * still returned text. LIVE_APP_TESTS_6 bugs 5 and 11.
 */
export type ProviderAttemptsSignal = {
	kind: "retries";
	attempts: number;
	intervalsMs: number[];
	outcome: "recovered" | "failed";
};
export type ProviderFilterSignal = { kind: "content_filter" };
export type ProviderSignalBody = ProviderAttemptsSignal | ProviderFilterSignal;
export type ProviderSignal = ProviderSignalBody & {
	/** Increasing per hook instance; lets consumers handle each signal once. */
	id: number;
	sessionId: string;
};

export function readProviderSignal(metadata: unknown): ProviderSignalBody | null {
	if (!metadata || typeof metadata !== "object") return null;
	const m = metadata as Record<string, unknown>;
	if (m.kind === "provider_content_filter") return { kind: "content_filter" };
	if (m.kind !== "provider_request_retries") return null;
	const attempts =
		typeof m.attempts === "number" && Number.isFinite(m.attempts)
			? Math.floor(m.attempts)
			: 0;
	if (attempts < 2) return null;
	const intervalsMs = Array.isArray(m.intervalsMs)
		? m.intervalsMs.filter(
				(v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0,
			)
		: [];
	return {
		kind: "retries",
		attempts,
		intervalsMs,
		outcome: m.outcome === "failed" ? "failed" : "recovered",
	};
}

/**
 * The note left in the chat after the model layer resent a request on its own
 * and it went through (Build 25), e.g. "The AI service is busy, retried automatically.
 * It went through on the 3rd try."
 */
export function providerRetryRecoveredNote(attempts: number): string {
	const n = Math.max(2, Math.floor(attempts));
	const suffix =
		n % 100 >= 11 && n % 100 <= 13
			? "th"
			: n % 10 === 1
				? "st"
				: n % 10 === 2
				? "nd"
				: n % 10 === 3
					? "rd"
					: "th";
	return `The AI service is busy, retried automatically. It went through on the ${n}${suffix} try.`;
}

const seconds = (ms: number) =>
	ms < 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;

/** "sent 6 times, about 2s, 4s, 8s, 16s and 32s apart" */
export function describeAttempts(
	attempts: number,
	intervalsMs: readonly number[],
): string {
	if (attempts < 2) return "";
	const gaps = intervalsMs.map(seconds);
	const spacing =
		gaps.length === 0
			? ""
			: gaps.length === 1
				? `, ${gaps[0]} apart`
				: `, about ${gaps.slice(0, -1).join(", ")} and ${gaps.at(-1)} apart`;
	return `The request was sent ${attempts} times${spacing}.`;
}
