/** Words in a mid-run message before the screen folds it to its first sentence. */
export const NARRATION_FOLD_WORDS = 25;

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/**
 * A mid-run message longer than about 25 words shows its first sentence and a
 * "more" link. The cap lives here, on the screen, not in the prompt.
 * Returns null when the message is short enough to show whole.
 */
export function foldNarration(
	text: string,
	maxWords = NARRATION_FOLD_WORDS,
): { short: string; rest: string } | null {
	const trimmed = text.trim();
	if (!trimmed || wordCount(trimmed) <= maxWords) return null;
	// Never fold code or a table: they are the content, not a remark.
	if (/```|^\s*\|.*\|\s*$/m.test(trimmed)) return null;
	const match = trimmed.match(/^[\s\S]*?[.!?](?=\s|$)/);
	const first = (match ? match[0] : trimmed).trim();
	// A long first sentence is cut at the word limit.
	const words = first.split(/\s+/);
	const short = words.length > maxWords ? `${words.slice(0, maxWords).join(" ")}...` : first;
	const rest = trimmed.slice(first.length).trim();
	if (!rest && words.length <= maxWords) return null;
	return { short, rest: rest || trimmed };
}

/** Matches a line that opens a heading or verification checklist: Details material. */
const DETAIL_START = /^(#{1,6}\s|\s*\d+\.\s|\s*[-*]\s+(?:[*_]{0,2})(?:verif|ports?\b|tests?\b|checks?\b|checked\b|tested\b|ran\b))/i;

/**
 * The final message is a card: line 1 says what happened, then at most three
 * short lines (what changed, how to open it, one thing to check). Headings,
 * tables, port notes and verification bullets fold under "Details".
 */
export function splitFinalAnswer(text: string): { lead: string; details: string } {
	const lines = text.replace(/\r\n/g, "\n").trim().split("\n");
	const lead: string[] = [];
	let i = 0;
	let shown = 0;
	let started = false;
	for (; i < lines.length; i++) {
		const line = lines[i] as string;
		if (!line.trim()) {
			if (started) lead.push(line);
			continue;
		}
		if (DETAIL_START.test(line) || shown >= 10) break;
		started = true;
		lead.push(line);
		shown += 1;
	}
	let details = lines.slice(i).join("\n").trim();
	// Wave 8, item 6: a label that opens a list ("What changed:") travels with
	// its list. If the list went under Details, the label goes there too; a
	// heading is never left alone with nothing under it.
	const label = /^\s*(?:[*_]{1,2})?[^.!?\n]{1,60}:(?:[*_]{1,2})?\s*$/;
	for (;;) {
		let last = lead.length - 1;
		while (last >= 0 && !(lead[last] as string).trim()) last--;
		if (last <= 0 || !label.test(lead[last] as string)) break;
		// With nothing under it at all, the label is simply dropped.
		if (details) details = `${(lead[last] as string).trim()}\n${details}`;
		lead.length = last;
	}
	return { lead: lead.join("\n").trim(), details };
}
