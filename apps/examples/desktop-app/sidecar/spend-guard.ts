/**
 * Helper-side daily spend limit (wave 11, item 10).
 *
 * The daily limit and today's spend live in the webview (routing settings and
 * the spend ledger). The webview mirrors both here whenever either changes, so
 * the helper can refuse the paid requests that start inside it (compaction and
 * team starts) without waiting for the screen. If the screen has never sent a
 * figure, nothing is blocked: the helper does not invent a limit.
 */
export type SpendGuardSnapshot = {
	/** Local date (YYYY-MM-DD) that `todayUsd` belongs to. */
	day: string;
	todayUsd: number;
	/** null = no limit. */
	dailyLimitUsd: number | null;
};

let current: SpendGuardSnapshot | undefined;

export function localDay(now: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function setSpendGuard(snapshot: SpendGuardSnapshot): void {
	const { day, todayUsd, dailyLimitUsd } = snapshot;
	if (typeof day !== "string" || !day) throw new Error("spend guard: day is required");
	if (typeof todayUsd !== "number" || !Number.isFinite(todayUsd) || todayUsd < 0) {
		throw new Error("spend guard: todayUsd must be a number of zero or more");
	}
	if (
		dailyLimitUsd !== null &&
		(typeof dailyLimitUsd !== "number" ||
			!Number.isFinite(dailyLimitUsd) ||
			dailyLimitUsd < 0)
	) {
		throw new Error("spend guard: dailyLimitUsd must be null or zero or more");
	}
	current = { day, todayUsd, dailyLimitUsd };
}

export function clearSpendGuard(): void {
	current = undefined;
}

/** A plain message when today's spend has reached the limit, otherwise undefined. */
export function spendGuardBlock(now: Date = new Date()): string | undefined {
	if (!current || current.dailyLimitUsd === null) return undefined;
	// A total from an earlier day no longer counts (the screen resets it).
	if (current.day !== localDay(now)) return undefined;
	if (current.todayUsd < current.dailyLimitUsd) return undefined;
	return `Today's estimated spend ($${current.todayUsd.toFixed(2)}) has reached your $${current.dailyLimitUsd.toFixed(2)} daily limit, so this was not started. Raise the limit in Settings > Routing to continue.`;
}
