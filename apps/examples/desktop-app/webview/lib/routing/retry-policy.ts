/**
 * Retry policy applied AFTER the runtime has finished its own retrying.
 *
 * The AI SDK already retries request-start failures (honoring Retry-After) and
 * the agent loop retries provider errors up to three more times, so a failure
 * that reaches the app has used those up. This layer therefore never loops: it
 * allows at most one extra attempt per failing request, only for transient
 * kinds, only when it is safe (no running or half-finished tool), and only
 * after the provider's Retry-After. Same-model provider failover is carried by
 * the request's `provider` preferences (OpenRouter), not by a model change.
 */
import type { ClassifiedError } from "./error-taxonomy";
import { describeErrorKind } from "./error-taxonomy";

/** Label of the banner button that resends on the same model (components/routing-panel.tsx). */
export const RETRY_BUTTON_LABEL = "Try again on the same model";

/** Extra attempts this layer may make for one failing request. */
export const MAX_APP_RETRIES = 1;
/** Longest wait the app will sit through on its own. */
export const MAX_AUTO_WAIT_MS = 60_000;
/** Default wait when the provider gave no Retry-After. */
export const DEFAULT_RETRY_DELAY_MS = 2_000;

export type RetryDecision =
	| {
			action: "retry";
			/** Wait at least this long before resending. */
			delayMs: number;
			/** Resend on the same model with provider failover allowed. */
			sameModel: true;
			/** Whether the app may do this without asking. */
			automatic: boolean;
			message: string;
	  }
	| {
			action: "stop";
			/** Why nothing is retried; shown to the user. */
			message: string;
			/** The user can fix this (key, credit, context). */
			actionable: boolean;
	  };

export type RetryContext = {
	error: ClassifiedError;
	/** Extra attempts already made by this layer for this request. */
	appAttempts: number;
	/** The user pressed Stop for this task. */
	cancelled: boolean;
	/** A tool call is running or its outcome is unknown. */
	toolsInFlight: boolean;
	/** The owner enabled one automatic resend. */
	autoRetryEnabled: boolean;
};

export function decideRetry(ctx: RetryContext): RetryDecision {
	const { error } = ctx;
	if (ctx.cancelled) {
		return {
			action: "stop",
			message: "Stopped by the user. Nothing was retried.",
			actionable: false,
		};
	}
	if (error.kind === "auth") {
		return {
			action: "stop",
			message: `${describeErrorKind("auth")} Check the key in Settings > Providers. Not retried.`,
			actionable: true,
		};
	}
	if (error.kind === "insufficient_credit") {
		return {
			action: "stop",
			message: `${describeErrorKind("insufficient_credit")} Add credit on OpenRouter, then send again. Not retried.`,
			actionable: true,
		};
	}
	if (!error.transient) {
		return {
			action: "stop",
			message: describeErrorKind(error.kind),
			actionable: error.kind === "context_overflow",
		};
	}
	if (ctx.toolsInFlight) {
		return {
			action: "stop",
			message:
				"A tool call may have been interrupted. Check the workspace before continuing so nothing runs twice.",
			actionable: true,
		};
	}
	if (ctx.appAttempts >= MAX_APP_RETRIES) {
		return {
			action: "stop",
			message: `${describeErrorKind(error.kind)} The extra attempt also failed. You can try again later or continue with another model.`,
			actionable: true,
		};
	}
	const delayMs = Math.max(error.retryAfterMs ?? 0, DEFAULT_RETRY_DELAY_MS);
	const withinAutoWait = delayMs <= MAX_AUTO_WAIT_MS;
	return {
		action: "retry",
		delayMs,
		sameModel: true,
		automatic: ctx.autoRetryEnabled && withinAutoWait,
		// Say only what will really happen. The timed resend exists only when the
		// owner turned on automatic retry; otherwise nothing is retried until the
		// user presses the button or sends the message again.
		message:
			ctx.autoRetryEnabled && withinAutoWait
				? `${describeErrorKind(error.kind)} One more attempt on the same model in ${Math.ceil(delayMs / 1000)}s.`
				: withinAutoWait
					? `${describeErrorKind(error.kind)} Nothing retries on its own. Press "${RETRY_BUTTON_LABEL}" to retry once, or send your message again.`
					: `${describeErrorKind(error.kind)} The provider asked for a ${Math.ceil(delayMs / 1000)}s wait, longer than the app waits on its own. Press "${RETRY_BUTTON_LABEL}" after that, or send your message again.`,
	};
}
