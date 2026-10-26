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

/**
 * `scope` says what the amount covers: takeover events carry the session's
 * running total; the spend-limit event carries today's spend across sessions.
 */
export function formatRoutingEventCost(
	usage: { costUsd: number; costKind?: string },
	scope: "session" | "today" = "session",
): string {
	const source =
		usage.costKind === "confirmed" ? "from OpenRouter" : "includes estimates";
	const label = scope === "today" ? "spent today" : "session total so far";
	return `${label} ${formatUsdPrecise(usage.costUsd)} (${source})`;
}
