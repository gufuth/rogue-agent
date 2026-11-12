/**
 * Wave 8, item 4: a red row says what failed, never the sentence a working
 * row would have said. "Opened http://127.0.0.1:4342/" on a red row read as
 * success; it becomes "Could not open the page in the app's browser".
 */

const VERB_BASE: Record<string, string> = {
	opened: "open",
	fetched: "fetch",
	searched: "search",
	read: "read",
	started: "start",
	wrote: "write",
	edited: "edit",
	ran: "run",
	listed: "list",
	loaded: "load",
	installed: "install",
};

const ALREADY_FAILED = /\b(could not|couldn't|did not work|failed|error)\b/i;

/** The plain failed sentence for a red row. `count` above 1 means the same step was tried again. */
export function failedRowLabel(text: string, count = 1): string {
	const label = text.replace(/\s+/g, " ").trim();
	if (!label) return count > 1 ? "A step did not work, retried" : "A step did not work";
	const retried = count > 1 ? ", retried" : "";
	if (ALREADY_FAILED.test(label)) return `${label}${retried}`;
	const page = label.match(/^(?:Opened|Opening|Open)\s+https?:\/\/\S+/i);
	if (page) return `Could not open the page in the app's browser${retried}`;
	const m = label.match(/^([A-Za-z]+)\s+(.*)$/);
	const base = m ? VERB_BASE[m[1].toLowerCase()] : undefined;
	if (m && base) return `Could not ${base} ${m[2]}${retried}`;
	return `${label} did not work${retried}`;
}
