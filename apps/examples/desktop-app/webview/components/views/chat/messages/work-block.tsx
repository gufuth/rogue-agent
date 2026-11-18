"use client";

import {
	WorkActivity,
	WorkActivityContent,
	WorkActivityTrigger,
} from "@cline/ui/components/agent-chat";
import { ChevronDown } from "lucide-react";
import { memo, type ReactNode } from "react";
import { formatElapsed } from "@/lib/run-progress";

/** "Worked for 1:20 · 6 steps". The count is of successful routine steps. */
export function workBlockLabel(
	durationMilliseconds: number | undefined,
	stepCount: number,
	stepNames: readonly string[] = [],
): string {
	const time =
		durationMilliseconds !== undefined && Number.isFinite(durationMilliseconds)
			? `Worked for ${formatElapsed(durationMilliseconds)}`
			: "Worked";
	if (stepNames.length > 0) {
		const [first, ...rest] = stepNames;
		const named = [first, ...rest.map((n) => n.charAt(0).toLowerCase() + n.slice(1))].join(", ");
		return stepCount > stepNames.length
			? `${time} · ${named} and ${stepCount - stepNames.length} more`
			: `${time} · ${named}`;
	}
	return stepCount > 0
		? `${time} · ${stepCount} ${stepCount === 1 ? "step" : "steps"}`
		: time;
}

/**
 * Collapsed summary row for a finished run's working rows. Expanding re-shows
 * the run's normal chat rows (tool calls, thinking traces, narration) under
 * the shared disclosure rail. Collapse state lives in the ui primitive, so
 * keying this block by the work item's stable id preserves it across renders.
 *
 * `usageLabel` is the run's cost and token line ("$0.012 · 4.1k in / 380 out
 * · 62% cached"), shown under the "Worked for" row; omitted when unknown.
 */
export const WorkBlock = memo(function WorkBlock({
	durationMilliseconds,
	toolCallCount,
	stepNames,
	usageLabel,
	usageTitle,
	label,
	children,
}: {
	durationMilliseconds?: number;
	toolCallCount: number;
	/** First plain phrases of what the run did, shown on the closed row. */
	stepNames?: readonly string[];
	usageLabel?: string | null;
	usageTitle?: string;
	/** Replaces the "Worked for" text, e.g. "4 earlier steps" while the run is live. */
	label?: string;
	children: ReactNode;
}) {
	return (
		<WorkActivity>
			<WorkActivityTrigger
				durationMilliseconds={durationMilliseconds}
				title="Click to list the steps the agent took. Problems are always shown outside this block."
				toolCallCount={toolCallCount}
			>
				<span className="cline-chat-tool-label">
					{label ?? workBlockLabel(durationMilliseconds, toolCallCount, stepNames)}
				</span>
				<ChevronDown aria-hidden="true" className="cline-chat-disclosure-icon size-4" />
			</WorkActivityTrigger>
			{usageLabel ? (
				<details className="mt-0.5" data-testid="turn-usage-details">
					<summary
						className="cursor-pointer select-none text-[calc(11rem/15)] text-calm-t3 hover:text-calm-t2"
						title="Cost and token counts for this run. The cost is also on the Done card."
					>
						Technical details
					</summary>
					<p
						className="mt-0.5 font-mono text-calm-t3 text-xs tabular-nums"
						data-testid="turn-usage"
						title={usageTitle}
					>
						{usageLabel}
					</p>
				</details>
			) : null}
			<WorkActivityContent>{children}</WorkActivityContent>
		</WorkActivity>
	);
});
