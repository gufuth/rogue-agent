import type { SpendSnapshot } from "./spend-ledger";

/**
 * The one way the app writes a dollar amount for "today". The bar above the
 * chat and the sidebar both call this on the same ledger snapshot, so they
 * can never show two different figures.
 */
export function formatSpendUsd(value: number): string {
	return `$${value.toFixed(Math.abs(value) < 1 ? 3 : 2)}`;
}

/** "$0.010 today" or "$0.010 / $20.00 today" when a daily cap is set. */
export function formatSpendToday(
	snapshot: Pick<SpendSnapshot, "todayUsd"> | null,
	dailyLimitUsd: number | null = null,
): string {
	const today = snapshot?.todayUsd ?? 0;
	return dailyLimitUsd === null
		? `${formatSpendUsd(today)} today`
		: `${formatSpendUsd(today)} / ${formatSpendUsd(dailyLimitUsd)} today`;
}
