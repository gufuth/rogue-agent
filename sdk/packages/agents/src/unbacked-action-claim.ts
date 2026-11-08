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

const PAST_OR_QUESTION =
	/\?|\b(earlier|previously|before|already|yesterday|last (?:time|session|week)|if i|when i|as i|you asked|would have|could have)\b/i;

// "I created a checklist below" describes the reply itself, not a change made
// somewhere else, so it is never a claim about the machine.
const IN_REPLY =
	/\b(below|above|here(?:'s| is| are)|following|attached|in this (?:reply|message|response))\b/i;

// A claim only counts when it names something outside the chat reply.
// "I ran the numbers" or "I wrote you a poem" must not trigger a nudge.
const EXTERNAL_OBJECT = new RegExp(
	String.raw`\b(files?|folders?|directory|directories|repo|repository|branch|commits?|tests?|scripts?|commands?|packages?|dependenc(?:y|ies)|config|database|migrations?|modules?|bugs?|backups?|builds?|services?|servers?|processes|settings?|cache)\b|\b[\w-]+\.(?:ts|tsx|js|jsx|json|md|py|txt|css|html|ya?ml|toml|sh|bat|rs|go|java|cpp|c)\b`,
	"i",
);

// These verbs are about the machine in any sentence.
const ALWAYS_EXTERNAL = /\b(?:installed|committed)\b/i;

export function findUnbackedActionClaim(text: string): string | undefined {
	// Ignore quoted/code content: a claim must be in plain prose.
	const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ");
	// Sentence by sentence, so a past-tense recap ("earlier I created...") or a
	// question is never taken for a claim about the current task.
	for (const sentence of prose.split(/(?<=[.!?\n])\s+/)) {
		if (PAST_OR_QUESTION.test(sentence) || IN_REPLY.test(sentence)) continue;
		const match = CLAIM.exec(sentence);
		if (
			match &&
			(ALWAYS_EXTERNAL.test(match[1] ?? "") || EXTERNAL_OBJECT.test(sentence))
		)
			return match[0].trim();
	}
	return undefined;
}

export const UNBACKED_ACTION_CLAIM_NOTICE =
	"The model said it made a change but did not call a tool, so nothing changed. Asking it to do it for real.";

export const UNBACKED_ACTION_CLAIM_NUDGE =
	"You wrote that you already did something, but no tool was called in this task, so nothing was changed. Make the change now with a tool, or say plainly that it has not been done.";
