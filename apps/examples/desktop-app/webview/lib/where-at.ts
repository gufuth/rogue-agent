/**
 * "Where are you at?" answered on the spot from what the progress bar already
 * knows. No model call, no cost, nothing sent: a few plain sentences.
 */
export type WhereAtInput = {
	busy: boolean;
	stageLabel: string | null;
	stageIndex: number | null;
	stageTotal: number | null;
	activity: string;
	worked: string | null;
	steps: number;
	costText: string | null;
	waitingOnYou: boolean;
	waitedFor: string | null;
};

export function whereAreYouAt(input: WhereAtInput): string[] {
	const lines: string[] = [];
	if (!input.busy) {
		lines.push("The agent is not working right now.");
	} else if (input.waitingOnYou) {
		lines.push(
			`It is waiting for your answer${input.waitedFor ? ` (${input.waitedFor} so far)` : ""}. It will not carry on until you reply.`,
		);
	} else if (input.stageLabel && input.stageIndex && input.stageTotal) {
		lines.push(`Stage ${input.stageIndex} of ${input.stageTotal}: ${input.stageLabel}.`);
	} else {
		lines.push("It is working.");
	}
	if (input.busy && !input.waitingOnYou && input.activity) {
		lines.push(`Right now: ${input.activity}.`);
	}
	const facts: string[] = [];
	if (input.worked) facts.push(`worked ${input.worked}`);
	if (input.steps > 0) facts.push(`${input.steps} ${input.steps === 1 ? "step" : "steps"} done`);
	if (input.costText) facts.push(`${input.costText} spent`);
	if (facts.length > 0) lines.push(`So far: ${facts.join(", ")}.`);
	return lines;
}
