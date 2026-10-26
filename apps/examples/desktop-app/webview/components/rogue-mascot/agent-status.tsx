"use client";

import { memo } from "react";
import type { RogueMascotState } from "@/lib/rogue-mascot-state";
import { RogueStatusModule } from "./rogue-stage";

export type AgentStatusCopy = {
	title: string;
	detail: string;
};

/**
 * Plain status text for the strip. Every line restates real state; none of it
 * implies progress. Working detail comes from the chat (activity label, a
 * running tool, streaming text); error copy points at the recovery controls
 * that already exist (routing banner buttons or the error row's actions).
 */
export function agentStatusCopy(
	state: RogueMascotState,
	{
		workingDetail,
		listeningDetail,
		recoveryInBanner,
	}: {
		workingDetail?: string | null;
		/** A named wait the runtime reports before output (activity label). */
		listeningDetail?: string | null;
		recoveryInBanner?: boolean;
	} = {},
): AgentStatusCopy | null {
	switch (state) {
		case "listening":
			return {
				title: "Request received",
				detail: listeningDetail || "Taking it in.",
			};
		case "working":
			return { title: "Working", detail: workingDetail || "Thinking" };
		case "approval":
			return {
				title: "Waiting for your approval",
				detail: "Nothing runs until you choose Approve or Reject.",
			};
		case "done":
			return { title: "Done", detail: "The result is above." };
		case "error":
			return {
				title: "Error",
				detail: recoveryInBanner
					? "This run did not finish. Choose how to continue in the notice below."
					: "This run did not finish. What happened is shown above; you can send the request again.",
			};
		default:
			return null;
	}
}

/**
 * The live mascot for a chat pane: one per pane, at the end of the
 * transcript. A two-tone module: the mascot on its pale Stage bay at the
 * left, the native panel with what is happening at the right. The mascot is
 * aria-hidden; the text is the polite live region.
 */
function AgentStatusImpl({
	state,
	workingDetail,
	listeningDetail,
	recoveryInBanner,
}: {
	state: RogueMascotState;
	workingDetail?: string | null;
	listeningDetail?: string | null;
	recoveryInBanner?: boolean;
}) {
	const copy = agentStatusCopy(state, {
		workingDetail,
		listeningDetail,
		recoveryInBanner,
	});
	if (!copy) return null;
	// The orange "Error" label lives on the Stage, beside the art's "!", where
	// #B65008 reads 4.64:1 in both themes; on the native panel it would fail
	// contrast in dark mode, so the title here stays in neutral body text.
	return (
		<RogueStatusModule
			className="mt-7 mb-2"
			data-testid="agent-status"
			state={state}
		>
			{/* biome-ignore lint/a11y/useSemanticElements: a live region around two paragraphs; <output> is for form results */}
			<div aria-live="polite" className="min-w-0 text-sm" role="status">
				<p
					className="font-semibold text-foreground"
					data-testid="agent-status-title"
				>
					{copy.title}
				</p>
				<p className="text-foreground" data-testid="agent-status-detail">
					{copy.detail}
				</p>
			</div>
		</RogueStatusModule>
	);
}

export const AgentStatus = memo(AgentStatusImpl);
