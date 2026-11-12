/**
 * The welcome screen's headline. It rotates on every opening (unlike the small
 * line under it, which holds for the day), and the one shown last is never
 * shown again straight away. Source: the S01 welcome candidates in
 * brand/mascot/COPY_BANK_MAPPING.csv, plus the original headline.
 *
 * Plain ASCII. One small localStorage record, nothing leaves the machine.
 */

export const HEADLINE_KEY = "rogue.welcomeHeadline";

export const WELCOME_HEADLINES: readonly string[] = [
	"What should I take care of?",
	"Start with the job.",
	"A clear instruction will do.",
	"Give me the work.",
	"Something need handling?",
	"Tell me what's on the list.",
	"The desk is open.",
	"Let's get to it.",
];

function readLast(): string | null {
	try {
		return window.localStorage.getItem(HEADLINE_KEY);
	} catch {
		return null;
	}
}

function writeLast(text: string): void {
	try {
		window.localStorage.setItem(HEADLINE_KEY, text);
	} catch {
		// Storage can be blocked; the headline still rotates, it just may repeat.
	}
}

/** Pick a headline other than the last one shown, and remember it. */
export function pickWelcomeHeadline(
	random: () => number = Math.random,
	last: string | null = readLast(),
): string {
	const pool = WELCOME_HEADLINES.filter((text) => text !== last);
	const choices = pool.length > 0 ? pool : WELCOME_HEADLINES;
	const index = Math.min(choices.length - 1, Math.floor(random() * choices.length));
	return choices[index];
}

export function welcomeHeadlineForOpening(): string {
	const text = pickWelcomeHeadline();
	writeLast(text);
	return text;
}
