import { parseTimestamp } from "@/hooks/use-session-history";
import { needsYouReason } from "@/lib/needs-you";

type SummaryThread = {
	id: string;
	status: string;
	startedAt?: string;
	totalCostUsd?: number;
};

export type ProjectSummary = {
	/**
	 * Sessions in the project that wait on a person: failed runs, and finished
	 * runs nobody has opened. Same rule as the "Needs you" list, so a running
	 * session never lights the dot.
	 */
	needsYou: number;
	/** Money spent today by sessions that started today. */
	todaySpendUsd: number;
};

function startOfDay(now: number): number {
	const day = new Date(now);
	day.setHours(0, 0, 0, 0);
	return day.getTime();
}

export function summarizeProject(
	threads: readonly SummaryThread[],
	_unreadSessionIds: ReadonlySet<string>,
	now: number = Date.now(),
	waitingSessionIds?: ReadonlySet<string>,
): ProjectSummary {
	const dayStart = startOfDay(now);
	let needsYou = 0;
	let todaySpendUsd = 0;
	for (const thread of threads) {
		if (needsYouReason(thread, now, waitingSessionIds) !== null) {
			needsYou += 1;
		}
		const started = parseTimestamp(thread.startedAt);
		if (started >= dayStart && (thread.totalCostUsd ?? 0) > 0) {
			todaySpendUsd += thread.totalCostUsd ?? 0;
		}
	}
	return { needsYou, todaySpendUsd };
}

/**
 * The day's spend under a project name. It is an estimate (sessions that
 * started today, from the history loaded so far), so it says "about".
 * Always shown, so a missing line never has to be explained: no spend
 * today (or nothing known) reads "$0.00 today".
 */
export function formatTodaySpend(usd: number): string {
	if (!(usd > 0)) return "$0.00 today";
	return `about ${usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`} today`;
}

export const TODAY_SPEND_HINT =
	"Everything spent today on this computer, across all projects. It is the same total as the bar above the chat.";
