/**
 * "Stop new work as the cap nears." A new message is not started once today's
 * spend is within 10% of the daily limit, so a run never begins with too little
 * room left to finish. A run already going is stopped at the limit itself
 * (routing-controller checkSpend).
 */
export const NEAR_CAP_FRACTION = 0.9;

export type SpendCapState = "ok" | "near" | "over";

export function spendCapState(todayUsd: number, limitUsd: number | null): SpendCapState {
	if (limitUsd === null) return "ok";
	if (todayUsd >= limitUsd) return "over";
	if (todayUsd >= limitUsd * NEAR_CAP_FRACTION) return "near";
	return "ok";
}
