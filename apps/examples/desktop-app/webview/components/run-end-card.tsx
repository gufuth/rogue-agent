"use client";

import { Check } from "lucide-react";
import { setProgressPaneOpen } from "@/lib/progress-pane-state";
import { doneInText, type RunEndSummary } from "@/lib/run-end";

/**
 * One line under the last message when a run finishes: a green tick and
 * "Done in 1:30", plus a link to the pane, where "What it made" holds the
 * Open, See what changed and Roll back buttons. The buttons are not repeated
 * here, so each lives in one place.
 */
export function RunEndCard({ summary }: { summary: RunEndSummary }) {
	return (
		<div
			className="relative z-0 mt-2 flex items-center gap-2 text-[13px] text-calm-t2"
			data-testid="run-end-card"
			role="status"
		>
			<Check aria-hidden="true" className="size-4 shrink-0 text-calm-done" />
			<span className="font-medium text-calm-t1" data-testid="run-end-line">
				{doneInText(summary)}
			</span>
			<button
				className="text-calm-t3 underline-offset-2 hover:text-calm-t1 hover:underline"
				data-testid="open-pane-link"
				onClick={() => setProgressPaneOpen(true)}
				title="Open the progress pane to see what it made and open it."
				type="button"
			>
				See what it made
			</button>
		</div>
	);
}
