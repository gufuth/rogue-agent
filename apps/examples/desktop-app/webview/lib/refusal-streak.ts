import { describeApprovalQuestion } from "@/lib/approval-touch-line";

/** After this many "Don't do it" answers in a row the run stops and asks what you want. */
export const REFUSAL_LIMIT = 3;

export type RefusalStreak = { refused: string[] };
export const NO_REFUSALS: RefusalStreak = { refused: [] };

export type RefusalStep = { streak: RefusalStreak; stop: boolean; message: string | null };

/** A "Yes" ends the streak. A "No" adds to it. The third "No" in a row asks to stop the run. */
export function stepRefusals(
	streak: RefusalStreak,
	answer: { kind: "approve" } | { kind: "reject"; toolName: string; input?: unknown },
): RefusalStep {
	if (answer.kind === "approve") return { streak: NO_REFUSALS, stop: false, message: null };
	const line = describeApprovalQuestion({ toolName: answer.toolName, input: answer.input }).replace(
		/^Allow Rogue Agent to /,
		"",
	).replace(/\?$/, "");
	const refused = [...streak.refused, line];
	if (refused.length < REFUSAL_LIMIT) return { streak: { refused }, stop: false, message: null };
	return {
		streak: NO_REFUSALS,
		stop: true,
		message: `You said no ${REFUSAL_LIMIT} times. Tell it what you want instead. Refused: ${refused.join("; ")}.`,
	};
}
