"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import {
	chooseVariant,
	GENERIC_WORKING_DETAIL,
	type MatrixSlot,
	variantPair,
} from "@/lib/copy-matrix";
import { EXPOSURE_MS } from "@/lib/flavor-pacing";
import { useCharacterLines, useUserAway } from "./environment";
import { RogueStatusModule } from "./rogue-stage";

export type AgentStatusCopy = {
	title: string;
	detail: string;
};

/** One honest line: it points above only when an error really is shown above. */
function errorSentence(errorShownAbove?: boolean): string {
	return errorShownAbove
		? "This run did not finish. What happened is shown above; you can send the request again."
		: "This run did not finish. You can send the request again.";
}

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
		approvalKind,
		variant = 0,
		errorShownAbove,
	}: {
		workingDetail?: string | null;
		/** A named wait the runtime reports before output (activity label). */
		listeningDetail?: string | null;
		recoveryInBanner?: boolean;
		/** True when the failed run's error is already on screen above this card. */
		errorShownAbove?: boolean;
		/**
		 * What the approval is for: "loop" when the run kept repeating one call
		 * and is asking whether to try another way or stop (it has no tool
		 * call to review, so it gets its own plain wording).
		 */
		approvalKind?: "tool" | "loop";
		/**
		 * Which wording of a plain fallback to use (lib/copy-matrix.ts). 0 is
		 * the canonical wording. Specific runtime detail always wins over it.
		 */
		variant?: number;
	} = {},
): AgentStatusCopy | null {
	switch (state) {
		case "listening": {
			if (listeningDetail) {
				return { title: "Request received", detail: listeningDetail };
			}
			const { title, detail } = variantPair("listening", variant);
			return { title, detail };
		}
		case "working": {
			if (workingDetail && workingDetail !== GENERIC_WORKING_DETAIL) {
				return { title: "Working", detail: workingDetail };
			}
			const { title, detail } = variantPair("working", variant);
			return { title, detail };
		}
		case "approval": {
			const { title, detail } = variantPair(
				approvalKind === "loop" ? "loopGuard" : "approval",
				variant,
			);
			return { title, detail };
		}
		case "done": {
			const { title, detail } = variantPair("done", variant);
			return { title, detail };
		}
		case "error":
			return {
				title: "Error",
				detail: recoveryInBanner
					? "This run did not finish. Choose how to continue in the notice below."
					: errorSentence(errorShownAbove),
			};
		default:
			return null;
	}
}

const MATRIX_STATES: ReadonlySet<string> = new Set<string>([
	"listening",
	"working",
	"approval",
	"done",
]);

/**
 * The matrix index for the current state: chosen the first time the plain
 * fallback is actually shown in this state, then held until the state changes,
 * so the wording never changes under a reader. 0 (the canonical wording) when
 * off. A specific runtime detail never uses up a wording.
 */
function useStateEntryVariant(
	state: RogueMascotState,
	enabled: boolean,
	needed: boolean,
	approvalKind?: "tool" | "loop",
): number {
	const held = useRef<{ slot: MatrixSlot; index: number | null } | null>(null);
	if (!enabled || !MATRIX_STATES.has(state)) {
		held.current = null;
		return 0;
	}
	const slot: MatrixSlot =
		state === "approval" && approvalKind === "loop"
			? "loopGuard"
			: (state as MatrixSlot);
	if (!held.current || held.current.slot !== slot) {
		held.current = { slot, index: null };
	}
	if (held.current.index === null && needed) {
		held.current.index = chooseVariant(slot);
	}
	return held.current.index ?? 0;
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
 * transcript. A card that hugs its content: the mascot at the left, what is
 * happening beside it. The mascot is aria-hidden; the text is the polite
 * live region.
 */
function AgentStatusImpl({
	state,
	workingDetail,
	listeningDetail,
	recoveryInBanner,
	approvalKind,
	retryCountdown,
	reasoningRunaway,
	flavor,
	onFlavorExposed,
	errorShownAbove,
}: {
	state: RogueMascotState;
	workingDetail?: string | null;
	listeningDetail?: string | null;
	recoveryInBanner?: boolean;
	/** True when the failed run's error is already on screen above this card. */
	errorShownAbove?: boolean;
	/** "loop" while the run's repeated-call question is waiting (own wording). */
	approvalKind?: "tool" | "loop";
	/** A pending provider resend; its seconds count down in the detail. */
	retryCountdown?: ProviderRetryCountdown | null;
	/** A request thinking with no output yet; its seconds count up. */
	reasoningRunaway?: ReasoningRunawayLive | null;
	/**
	 * The quip half of an earned character line (working or done). The
	 * factual half is already in the detail (the live region); this is
	 * decoration only, and the caller has already paced it.
	 */
	flavor?: string | null;
	/**
	 * Called once the quip has been on screen for EXPOSURE_MS with the window
	 * focused and not cut off; only then does it count as shown.
	 */
	onFlavorExposed?: (() => void) | null;
}) {
	const userAway = useUserAway();
	const characterLines = useCharacterLines();
	// The plain fallback wording takes turns (lib/copy-matrix.ts). It is picked
	// once when the state is entered and kept while the state is on screen.
	// Off when character lines are off, and for Done while an earned Done line
	// is already carrying the state (its factual half is the canonical wording).
	const fallbackInUse =
		state === "working"
			? !workingDetail || workingDetail === GENERIC_WORKING_DETAIL
			: state === "listening"
				? !listeningDetail
				: true;
	const variant = useStateEntryVariant(
		state,
		characterLines && !(state === "done" && flavor),
		fallbackInUse,
		approvalKind,
	);
	const copy = agentStatusCopy(state, {
		workingDetail,
		listeningDetail,
		recoveryInBanner,
		approvalKind,
		variant,
		errorShownAbove,
	});
	// Only a working agent can be "away": it keeps going while nobody watches.
	const away = userAway && state === "working";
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
	// One secondary line, only in working or done, never with a retry
	// countdown or the reasoning count-up, never while the window is away.
	// Approval and error get nothing even if a line is passed (hard cut: the
	// line is unmounted, no fade).
	const flavorText =
		!copy || !characterLines || away || countdown || thinking
			? null
			: state === "working" || state === "done"
				? (flavor ?? null)
				: null;
	const flavorRef = useRef<HTMLParagraphElement | null>(null);
	// A line that would be cut off at this width is suppressed, never
	// ellipsized. jsdom reports zero widths, so it never suppresses there.
	const [cutOff, setCutOff] = useState(false);
	useLayoutEffect(() => {
		const element = flavorRef.current;
		if (!flavorText || !element) {
			setCutOff(false);
			return;
		}
		const measure = () =>
			setCutOff(element.scrollWidth > element.clientWidth + 1);
		measure();
		window.addEventListener("resize", measure);
		return () => window.removeEventListener("resize", measure);
	}, [flavorText]);
	const exposedRef = useRef(onFlavorExposed);
	exposedRef.current = onFlavorExposed;
	// Count the quip as shown only after EXPOSURE_MS of focused, visible time.
	useEffect(() => {
		if (!flavorText || cutOff) return;
		let timer: number | undefined;
		const looking = () => !document.hidden && document.hasFocus();
		const stop = () => {
			if (timer !== undefined) window.clearTimeout(timer);
			timer = undefined;
		};
		const start = () => {
			stop();
			if (!looking()) return;
			timer = window.setTimeout(() => {
				timer = undefined;
				if (looking()) exposedRef.current?.();
			}, EXPOSURE_MS);
		};
		start();
		window.addEventListener("focus", start);
		window.addEventListener("blur", stop);
		document.addEventListener("visibilitychange", start);
		return () => {
			stop();
			window.removeEventListener("focus", start);
			window.removeEventListener("blur", stop);
			document.removeEventListener("visibilitychange", start);
		};
	}, [flavorText, cutOff]);
	if (!copy) return null;
	// A blurred or minimised window is not proof anyone left, so the away
	// title only says where the window is. The detail keeps the real runtime
	// fact (Stopping, a retry, the running step).
	const title = away ? "Window in the background" : copy.title;
	const detail = copy.detail;
	// The orange "Error" label lives on the Stage, beside the art's "!", where
	// #F0782A reads 6.7:1 in both themes. The title is a muted uppercase label
	// (CSS); it takes the approval blue or error orange only on the dark card,
	// where both clear contrast (rogue-mascot.css).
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
					className="font-semibold text-muted-foreground"
					data-testid="agent-status-title"
				>
					{title}
				</p>
				<p
					className="font-medium text-foreground"
					data-testid="agent-status-detail"
				>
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
					className={`min-w-0 select-none overflow-hidden whitespace-nowrap not-italic text-muted-foreground${cutOff ? " invisible" : ""}`}
					data-suppressed={cutOff ? "true" : undefined}
					data-testid="agent-status-flavor"
					ref={flavorRef}
				>
					{flavorText}
				</p>
			) : null}
		</RogueStatusModule>
	);
}

export const AgentStatus = memo(AgentStatusImpl);
