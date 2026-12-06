/**
 * Takeover decisions: which model could continue, and whether the app may
 * switch by itself. Pure; the caller supplies the facts.
 *
 * Rules (MODEL_ENGINE_DIRECTIVE.md):
 * - Never swap model families silently. Auto takeover is OFF by default and,
 *   when on, applies only to poor progress and structural declines.
 * - A model that already failed or declined this unchanged request is skipped.
 * - An unavailable model is reported, never replaced behind the user's back.
 * - After Stop, nothing starts.
 */
import {
	MODEL_PROFILES,
	type ModelProfile,
	type ModelProfileId,
	profileForOpenRouterModelId,
} from "../model-profiles";
import type { RoutingReason } from "./types";

/** Order tried from each profile. From the main agent (anthropic/claude-sonnet-5.5): GPT-6 Luna (openai/gpt-6-luna; open-weight parity qwen/qwen4-35b-a3b). Escalation options: openai/gpt-6.1-sol, moonshotai/kimi-k3. */
const PREFERENCE: Record<ModelProfileId, ModelProfileId[]> = {
	"kimi-main": ["qwen-coder"],
	"qwen-coder": ["kimi-main"],
	"deepseek-reasoning": ["qwen-coder"],
	// Presets never hand over to another model on their own.
	"preset-best": [],
	"preset-balanced": [],
	"preset-budget": [],
};

export function candidatesFor(input: {
	currentModelId: string;
	/** Models already tried or declined for this same unchanged request. */
	triedModelIds?: readonly string[];
	/** Models this session found unavailable. */
	unavailableModelIds?: readonly string[];
}): ModelProfile[] {
	const skip = new Set([
		input.currentModelId,
		...(input.triedModelIds ?? []),
		...(input.unavailableModelIds ?? []),
	]);
	const current = profileForOpenRouterModelId(input.currentModelId);
	const order: ModelProfileId[] = current
		? PREFERENCE[current.profileId]
		: (MODEL_PROFILES.filter((p) => !p.preset).map((p) => p.profileId) as ModelProfileId[]);
	return order
		.map((id) => MODEL_PROFILES.find((profile) => profile.profileId === id))
		.filter(
			(profile): profile is ModelProfile =>
				profile !== undefined && !skip.has(profile.openRouterModelId),
		);
}

export type TakeoverDecision =
	| {
			mode: "auto";
			target: ModelProfile;
			candidates: ModelProfile[];
			notice: string;
	  }
	| {
			mode: "offer";
			candidates: ModelProfile[];
			notice: string;
	  }
	| { mode: "none"; candidates: []; notice: string };

export type TakeoverContext = {
	reason: Extract<
		RoutingReason,
		"infra_failure" | "poor_progress" | "model_declined" | "model_unavailable"
	>;
	currentModelId: string;
	triedModelIds?: readonly string[];
	unavailableModelIds?: readonly string[];
	autoTakeover: boolean;
	cancelled: boolean;
	spendLimitReached: boolean;
	/**
	 * For declines: true only when a structural signal (a refusal field or a
	 * provider filter flag) identified it. `false` means the person pressed
	 * "Continue with another model": never auto, and the notice stays neutral.
	 */
	structuralSignal: boolean;
	/** Auto takeovers already made for this request. Capped at one. */
	autoTakeoversForRequest: number;
};

export function decideTakeover(ctx: TakeoverContext): TakeoverDecision {
	if (ctx.cancelled) {
		return {
			mode: "none",
			candidates: [],
			notice: "Stopped by the user. No other model was started.",
		};
	}
	const candidates = candidatesFor(ctx);
	if (candidates.length === 0) {
		return {
			mode: "none",
			candidates: [],
			notice:
				"No other model is left to try for this request. Every profile has already been used or is unavailable.",
		};
	}
	const first = candidates[0] as ModelProfile;
	const autoEligible =
		ctx.autoTakeover &&
		!ctx.spendLimitReached &&
		ctx.autoTakeoversForRequest < 1 &&
		(ctx.reason === "poor_progress" ||
			(ctx.reason === "model_declined" && ctx.structuralSignal));
	if (autoEligible) {
		return {
			mode: "auto",
			target: first,
			candidates,
			notice: `Switching to ${first.displayName} automatically (auto takeover is on).`,
		};
	}
	// A decline with no structural signal only happens when the person pressed
	// "Continue with another model": the app has no evidence of a refusal, so
	// the notice stays neutral and never guesses one (LIVE_APP_TESTS_7 new
	// bug 6: a plain answer was logged as "may have declined").
	return {
		mode: "offer",
		candidates,
		notice: `You can continue with ${first.displayName}.`,
	};
}
