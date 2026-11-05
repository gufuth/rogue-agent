import type { ChatSessionStatus } from "@/lib/chat-schema";

/**
 * The six approved Rogue Agent mascot states (Build 14 brand package,
 * brand/mascot/STATES_AND_MOTION.md). Each one must match real agent state.
 */
export type RogueMascotState =
	| "idle"
	| "listening"
	| "working"
	| "approval"
	| "done"
	| "error";

export const ROGUE_MASCOT_STATES: readonly RogueMascotState[] = [
	"idle",
	"listening",
	"working",
	"approval",
	"done",
	"error",
];

/** Routing banner kinds that report a failure or a block (use-routing-engine). */
const FAILURE_BANNER_KINDS = new Set(["failure", "stall", "spend"]);

/**
 * Everything the mascot may react to. Every field is read from existing app
 * state (useChatSession, useRoutingEngine, the transcript); nothing here is a
 * mascot-only timer or flag.
 */
export type MascotRunInput = {
	status: ChatSessionStatus;
	/** A history session is being opened or hydrated (status reads "starting"). */
	isSessionSwitching?: boolean;
	/** Tool calls waiting for the owner's Approve / Reject. */
	pendingToolApprovalCount: number;
	/**
	 * Loop-guard / mistake-limit questions waiting for the owner ("Continue or
	 * Stop"). They travel the ask-question channel but block the run exactly
	 * like an approval, so they read as approval (needs you), not working.
	 */
	pendingMistakeLimitCount?: number;
	/** How the latest turn ended (ChatApiResult.finishReason), null if unknown. */
	lastFinishReason?: string | null;
	/** Session-level error string shown by the chat (null when clear). */
	error?: string | null;
	/** An error row after the latest user prompt that a later success did not recover. */
	latestTurnHasUnrecoveredError?: boolean;
	/** The latest turn produced assistant text (the result the owner sees). */
	latestTurnHasAssistantResult?: boolean;
	/** The newest transcript row is the owner's own prompt (just submitted). */
	lastMessageIsUserPrompt?: boolean;
	/** A cloud sandbox is provisioning: an active operation, not reception. */
	isProvisioning?: boolean;
	/** Kind of the routing banner on screen, if any. */
	routingBannerKind?: string | null;
};

/**
 * The one place real chat state becomes a mascot state. Order matters:
 *
 * 1. switching/hydrating: nothing real is running yet -> idle
 * 2. a pending tool approval -> approval (stays until the owner decides)
 * 3. "starting" right after the owner's prompt -> listening; any other
 *    "starting" (cloud provisioning) -> working
 * 4. running / stopping -> working
 * 5. a real failure or block (failed/error status, failure/stall/spend
 *    banner, unrecovered error row, session error) -> error
 * 6. cancelled -> idle (a stopped run is never "done")
 * 7. completed with finishReason "completed" and an assistant result -> done
 *    (max_iterations / mistake_limit also report "completed"; never done)
 * 8. anything else -> idle
 *
 * Ordinary ask-question prompts are not permission requests, so they never
 * map to approval. The exception is the desktop loop-guard / mistake-limit
 * question, which halts the run until the owner answers: it counts as
 * waiting (approval).
 */
export function deriveMascotState(input: MascotRunInput): RogueMascotState {
	const { status } = input;
	if (input.isSessionSwitching) return "idle";
	if (input.pendingToolApprovalCount > 0) return "approval";
	if ((input.pendingMistakeLimitCount ?? 0) > 0) return "approval";
	if (status === "starting") {
		return !input.isProvisioning && input.lastMessageIsUserPrompt
			? "listening"
			: "working";
	}
	if (status === "running" || status === "stopping") return "working";
	if (
		status === "failed" ||
		status === "error" ||
		(input.routingBannerKind != null &&
			FAILURE_BANNER_KINDS.has(input.routingBannerKind)) ||
		input.latestTurnHasUnrecoveredError ||
		Boolean(input.error?.trim())
	) {
		return "error";
	}
	if (status === "cancelled") return "idle";
	if (
		status === "completed" &&
		input.lastFinishReason === "completed" &&
		input.latestTurnHasAssistantResult
	) {
		return "done";
	}
	return "idle";
}

/** Whether a routing banner kind counts as a failure for the mascot. */
export function isFailureBannerKind(kind: string | null | undefined): boolean {
	return kind != null && FAILURE_BANNER_KINDS.has(kind);
}

/**
 * Asset for a state. One canonical black art set serves every theme
 * (brand/mascot/DARK_SET.md): the app places it on the dark Agent Stage,
 * the art itself never inverts.
 */
export function mascotAssetName(state: RogueMascotState): string {
	return `${state}.svg`;
}

export const ROGUE_MASCOT_ASSET_BASE = "/rogue-agent/assets/svg";

export function mascotAssetPath(state: RogueMascotState): string {
	return `${ROGUE_MASCOT_ASSET_BASE}/${mascotAssetName(state)}`;
}

/** Agent id the sidecar puts on the loop-guard / mistake-limit question. */
export const MISTAKE_LIMIT_ASK_AGENT_ID = "desktop-mistake-limit";

/** How many pending ask-questions are loop-guard questions. */
export function countPendingMistakeLimitQuestions(
	items: ReadonlyArray<{ context?: { agentId?: string } }>,
): number {
	return items.filter(
		(item) => item.context?.agentId === MISTAKE_LIMIT_ASK_AGENT_ID,
	).length;
}
