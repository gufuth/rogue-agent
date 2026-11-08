/**
 * Rogue Agent: open models sometimes write "I've created the file" in a turn
 * that called no tool, so nothing changed. This finds that claim. It is only
 * used when the whole run has made zero tool calls, so a summary after real
 * work is never flagged.
 */
const ACTION_VERBS =
	"created|wrote|saved|updated|edited|modified|deleted|removed|installed|ran|executed|fixed|renamed|moved|added|implemented|built|committed";

const CLAIM = new RegExp(
	String.raw`\b(?:I(?:'ve| have)?|I just|I went ahead and)\s+(?:now\s+|successfully\s+)?(${ACTION_VERBS})\b`,
	"i",
);

export function findUnbackedActionClaim(text: string): string | undefined {
	// Ignore quoted/code content: a claim must be in plain prose.
	const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ");
	const match = CLAIM.exec(prose);
	return match ? match[0].trim() : undefined;
}

export const UNBACKED_ACTION_CLAIM_NOTICE =
	"The model said it made a change but did not call a tool, so nothing changed. Asking it to do it for real.";

export const UNBACKED_ACTION_CLAIM_NUDGE =
	"You wrote that you already did something, but no tool was called in this task, so nothing was changed. Make the change now with a tool, or say plainly that it has not been done.";
