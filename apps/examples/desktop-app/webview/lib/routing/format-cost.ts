/**
 * Cost text for the routing log (LIVE_APP_TESTS_7 new bug 8). The usage on a
 * routing event is the session's running total at that moment, and cents
 * rounding showed a real $0.0022 as "$0.00 from OpenRouter". Amounts under a
 * cent keep four decimals, and the label says it is the session total.
 */
export function formatUsdPrecise(value: number): string {
	if (!Number.isFinite(value)) return "$0.00";
	if (value > 0 && value < 0.01) return `$${value.toFixed(4)}`;
	return `$${value.toFixed(2)}`;
}

export function formatRoutingEventCost(usage: {
	costUsd: number;
	costKind?: string;
}): string {
	const source =
		usage.costKind === "confirmed" ? "from OpenRouter" : "includes estimates";
	return `session total so far ${formatUsdPrecise(usage.costUsd)} (${source})`;
}
