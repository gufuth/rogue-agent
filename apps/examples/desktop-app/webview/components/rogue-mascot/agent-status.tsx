"use client";

import { memo, useEffect, useState } from "react";
import {
	describeReasoningRunaway,
	type ReasoningRunawayLive,
} from "@/lib/model-guard-notices";
import {
	describeProviderRetryCountdown,
	type ProviderRetryCountdown,
	providerRetrySecondsLeft,
} from "@/lib/provider-retry-notice";
import type { RogueMascotState } from "@/lib/rogue-mascot-state";
import { FLAVORS } from "@/lib/status-flavor";
import { useCharacterLines, useUserAway } from "./environment";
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
			return { title: "Run finished", detail: "The result is above." };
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
 * Build 19: the "still thinking, no output yet" seconds, counted up once a
 * second from when the notice arrived. Only this text re-renders; its one
 * timer stops on unmount (output started, Stop, or the turn ended).
 */
function ReasoningRunawayText({ live }: { live: ReasoningRunawayLive }) {
	const { notice, receivedAt } = live;
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, []);
	return <>{describeReasoningRunaway(notice, now - receivedAt)}</>;
}

/**
 * The live mascot for a chat pane: one per pane, at the end of the
 * transcript. A two-tone module: the mascot on its dark Stage bay at the
 * left, the native panel with what is happening at the right. The mascot is
 * aria-hidden; the text is the polite live region.
 */
function AgentStatusImpl({
	state,
	workingDetail,
	listeningDetail,
	recoveryInBanner,
	retryCountdown,
	reasoningRunaway,
	flavor,
}: {
	state: RogueMascotState;
	workingDetail?: string | null;
	listeningDetail?: string | null;
	recoveryInBanner?: boolean;
	/** A pending provider resend; its seconds count down in the detail. */
	retryCountdown?: ProviderRetryCountdown | null;
	/** A request thinking with no output yet; its seconds count up. */
	reasoningRunaway?: ReasoningRunawayLive | null;
	/**
	 * The quip half of an event-earned character line. The factual half is
	 * already in workingDetail (the live region); this is decoration only.
	 */
	flavor?: string | null;
}) {
	const userAway = useUserAway();
	const characterLines = useCharacterLines();
	const copy = agentStatusCopy(state, {
		workingDetail,
		listeningDetail,
		recoveryInBanner,
	});
	if (!copy) return null;
	// Only a working agent can be "away": it keeps going while nobody watches.
	const away = userAway && state === "working";
	// A blurred or minimised window is not proof anyone left, so the away
	// copy only says where the window is and that the run is still going.
	const title = away ? "Window in the background" : copy.title;
	const detail = away ? "The run is still active." : copy.detail;
	const countdown =
		retryCountdown && (state === "working" || state === "listening")
			? retryCountdown
			: null;
	const thinking =
		!countdown &&
		reasoningRunaway &&
		(state === "working" || state === "listening")
			? reasoningRunaway
			: null;
	// One secondary line, never in approval, error or listening, never with a
	// retry countdown or the reasoning count-up, never while the window is away.
	// Done always carries its dry sign-off; Working carries an earned quip.
	const flavorText =
		!characterLines || away || countdown || thinking
			? null
			: state === "done"
				? FLAVORS.done.quip
				: state === "working"
					? (flavor ?? null)
					: null;
	// The orange "Error" label lives on the Stage, beside the art's "!", where
	// #F0782A reads 6.7:1 in both themes; on the native panel it would fail
	// contrast in dark mode, so the title here stays in neutral body text.
	return (
		<RogueStatusModule
			away={away}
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
					{title}
				</p>
				<p className="text-foreground" data-testid="agent-status-detail">
					{countdown ? (
						<>
							{/* The ticking seconds are not re-announced every second;
							    screen readers get the wait once, as it arrived. */}
							<span aria-hidden="true" data-testid="agent-status-countdown">
								<ProviderRetryCountdownText countdown={countdown} />
							</span>
							<span className="sr-only">{detail}</span>
						</>
					) : thinking ? (
						<>
							{/* The count-up is not re-announced every second;
							    screen readers get the notice once, as it arrived. */}
							<span aria-hidden="true" data-testid="agent-status-thinking">
								<ReasoningRunawayText live={thinking} />
							</span>
							<span className="sr-only">{detail}</span>
						</>
					) : (
						detail
					)}
				</p>
			</div>
			{flavorText ? (
				<p
					aria-hidden="true"
					className="mt-0.5 truncate text-xs text-muted-foreground"
					data-testid="agent-status-flavor"
				>
					{flavorText}
				</p>
			) : null}
		</RogueStatusModule>
	);
}

export const AgentStatus = memo(AgentStatusImpl);
