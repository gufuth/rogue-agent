"use client";

import { ChevronRight } from "lucide-react";
import type { ChatMessage } from "@/lib/chat-schema";
import { stepPhrase } from "@/lib/work-names";

/**
 * Failures a later step got past, folded into one quiet grey line:
 * "2 steps retried, then worked". Grey on purpose: red is only for a failure
 * that is still a problem when the run ends. Open it to see which steps.
 */
export function RecoveredSteps({
	messages,
	kind = "retried",
}: {
	messages: ChatMessage[];
	/**
	 * "retried": a later step did the same thing again and it worked.
	 * "continued": the work went on, but these steps were never done again.
	 */
	kind?: "retried" | "continued";
}) {
	if (messages.length === 0) return null;
	const n = messages.length;
	const names = messages.map((m) => stepPhrase(m)).filter((name): name is string => Boolean(name));
	return (
		<details className="group text-[12px] text-calm-t3" data-testid="recovered-steps">
			<summary
				className="flex cursor-pointer select-none list-none items-center gap-1.5 py-0.5 hover:text-calm-t2"
				title={
					kind === "continued"
						? "These steps failed and were not tried again. The job went on without them."
						: "These steps did not work the first time. The agent tried again and the job went on."
				}
			>
				<ChevronRight aria-hidden="true" className="size-3 transition-transform group-open:rotate-90" />
				<span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-calm-ask/70" />
				{kind === "continued"
					? `${n} earlier ${n === 1 ? "failure" : "failures"}, work continued`
					: `${n} ${n === 1 ? "step" : "steps"} retried, then worked`}
			</summary>
			<ul className="mt-0.5 ml-5 space-y-0.5 text-calm-t3" data-testid="recovered-list">
				{names.map((name, i) => (
					<li key={`${name}_${i}`}>{name}</li>
				))}
			</ul>
		</details>
	);
}
