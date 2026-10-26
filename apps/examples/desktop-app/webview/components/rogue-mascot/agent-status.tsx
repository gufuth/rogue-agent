"use client";

import { memo, useEffect, useState } from "react";
import {
	describeProviderRetryCountdown,
	type ProviderRetryCountdown,
	providerRetrySecondsLeft,
} from "@/lib/provider-retry-notice";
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
 * The resend wait, counted down once a second from when the notice arrived.
 * Only this text re-renders; its one timer runs while seconds are left and
 * stops at 0 or when the wait clears (unmount). Text only, so nothing moves
 * under reduced motion.
 */
function ProviderRetryCountdownText({
	countdown,
}: {
	countdown: ProviderRetryCountdown;
}) {
	const { wait, receivedAt } = countdown;
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		setNow(Date.now());
		if (providerRetrySecondsLeft(wait, Date.now() - receivedAt) <= 0) return;
		const timer = window.setInterval(() => {
			const current = Date.now();
			setNow(current);
			if (providerRetrySecondsLeft(wait, current - receivedAt) <= 0) {
				window.clearInterval(timer);
			}
		}, 1000);
		return () => window.clearInterval(timer);
	}, [wait, receivedAt]);
	return <>{describeProviderRetryCountdown(wait, now - receivedAt)}</>;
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
	retryCountdown,
}: {
	state: RogueMascotState;
	workingDetail?: string | null;
	listeningDetail?: string | null;
	recoveryInBanner?: boolean;
	/** A pending provider resend; its seconds count down in the detail. */
	retryCountdown?: ProviderRetryCountdown | null;
}) {
	const copy = agentStatusCopy(state, {
		workingDetail,
		listeningDetail,
		recoveryInBanner,
	});
	if (!copy) return null;
	const countdown =
		retryCountdown && (state === "working" || state === "listening")
			? retryCountdown
			: null;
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
					{countdown ? (
						<>
							{/* The ticking seconds are not re-announced every second;
							    screen readers get the wait once, as it arrived. */}
							<span aria-hidden="true" data-testid="agent-status-countdown">
								<ProviderRetryCountdownText countdown={countdown} />
							</span>
							<span className="sr-only">{copy.detail}</span>
						</>
					) : (
						copy.detail
					)}
				</p>
			</div>
		</RogueStatusModule>
	);
}

export const AgentStatus = memo(AgentStatusImpl);
