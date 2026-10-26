"use client";

import {
	WorkActivity,
	WorkActivityContent,
	WorkActivityTrigger,
} from "@cline/ui/components/agent-chat";
import { memo, type ReactNode } from "react";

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
	usageLabel,
	usageTitle,
	children,
}: {
	durationMilliseconds?: number;
	toolCallCount: number;
	usageLabel?: string | null;
	usageTitle?: string;
	children: ReactNode;
}) {
	return (
		<WorkActivity>
			<WorkActivityTrigger
				durationMilliseconds={durationMilliseconds}
				toolCallCount={toolCallCount}
			/>
			{usageLabel ? (
				<p
					className="mt-0.5 font-mono text-muted-foreground text-xs tabular-nums"
					data-testid="turn-usage"
					title={usageTitle}
				>
					{usageLabel}
				</p>
			) : null}
			<WorkActivityContent>{children}</WorkActivityContent>
		</WorkActivity>
	);
});
