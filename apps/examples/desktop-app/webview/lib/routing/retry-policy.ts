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
	/**
	 * Times the model layer already sent this request on its own (the AI SDK
	 * retries 5xx and 429 before the failure reaches the app), when known.
	 */
	providerAttempts?: number;
};

/** " It was already sent 6 times." or "" */
export function alreadySentText(providerAttempts: number | undefined): string {
	return providerAttempts && providerAttempts > 1
		? ` It was already sent ${providerAttempts} times.`
		: "";
}

export function decideRetry(ctx: RetryContext): RetryDecision {
	const { error } = ctx;
	const already = alreadySentText(ctx.providerAttempts);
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
	// The routing 404 (no provider fits the provider settings) is not
	// transient and never retried automatically, but the user can change the
	// settings and send again from the banner like any other failure
	// (LIVE_APP_TESTS_7 new bug 4). Each press is the user's, so it is not
	// capped by MAX_APP_RETRIES.
	if (error.kind === "provider_routing") {
		if (ctx.toolsInFlight) {
			return {
				action: "stop",
				message:
					"A tool call may have been interrupted. Check the workspace before continuing so nothing runs twice.",
				actionable: true,
			};
		}
		return {
			action: "retry",
			delayMs: 0,
			sameModel: true,
			automatic: false,
			message: `${describeErrorKind(error.kind)}${already} Change the provider settings in Settings > Routing if needed, then press "${RETRY_BUTTON_LABEL}", or continue with another model.`,
		};
	}
	if (!error.transient) {
		return {
			action: "stop",
			message: `${describeErrorKind(error.kind)}${already}`,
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
			message: `${describeErrorKind(error.kind)}${already} The extra attempt also failed. You can try again later or continue with another model.`,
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
		// Say only what will really happen, and never claim nothing retried: the
		// model layer may already have resent the request (bug 5). The timed app
		// resend exists only when the owner turned on automatic retry.
		message:
			ctx.autoRetryEnabled && withinAutoWait
				? `${describeErrorKind(error.kind)}${already} One more automatic attempt on the same model in about ${Math.ceil(delayMs / 1000)}s.`
				: withinAutoWait
					? `${describeErrorKind(error.kind)}${already} Press "${RETRY_BUTTON_LABEL}" to try once more, or continue with another model.`
					: `${describeErrorKind(error.kind)}${already} The provider asked for a ${Math.ceil(delayMs / 1000)}s wait, longer than the app waits on its own. Press "${RETRY_BUTTON_LABEL}" after that, or continue with another model.`,
	};
}
