import type { SpendSnapshot } from "./spend-ledger";

/**
 * The one way the app writes a dollar amount for "today". The bar above the
 * chat and the sidebar both call this on the same ledger snapshot, so they
 * can never show two different figures.
 */
export function formatSpendUsd(value: number): string {
	return `$${value.toFixed(Math.abs(value) < 1 ? 3 : 2)}`;
}

/** A limit reads as a plain number: "$20" for a whole figure, "$7.50" otherwise. */
function formatLimitUsd(value: number): string {
	return Number.isInteger(value)
		? `$${value}`
		: `$${value.toFixed(Math.abs(value) < 1 ? 3 : 2)}`;
}

/** "Spent today: $0.010" or "Spent today: $0.010 of $20" when a daily cap is set. */
export function formatSpendToday(
	snapshot: Pick<SpendSnapshot, "todayUsd"> | null,
	dailyLimitUsd: number | null = null,
): string {
	const today = snapshot?.todayUsd ?? 0;
	return dailyLimitUsd === null
		? `Spent today: ${formatSpendUsd(today)}`
		: `Spent today: ${formatSpendUsd(today)} of ${formatLimitUsd(dailyLimitUsd)}`;
}
