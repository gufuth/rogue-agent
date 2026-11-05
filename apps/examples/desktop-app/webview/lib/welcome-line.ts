/**
 * The rotating welcome line under the welcome screen's locked title and
 * subtitle (neither is replaced). Source: the curated bank from the Taste
 * Audit V3 (25 lines, ids kept as audited).
 *
 * Rules (audit "Implementation boundaries" 2, 3 and 9):
 * - One line per calendar day: it is chosen on the first welcome screen of the
 *   day and stays put, so new chats do not reshuffle it.
 * - The previously displayed line is never chosen again, across every pool.
 * - First ever opening uses the first-opening pool; a gap of a week or more
 *   uses the long-gap line; after 11 pm the late line. Early morning has no
 *   line of its own and uses the normal pool. A pool with no eligible line
 *   falls back to the normal pool.
 * - Plain ASCII, no state claims. Nothing leaves the machine: one small
 *   localStorage record.
 */

export type WelcomeLine = { id: string; text: string };

export const WELCOME_KEY = "rogue.welcomeLine";

const RETURN: readonly WelcomeLine[] = [
	{ id: "W-RETURN-02", text: "Another assignment, if you've got one." },
	{ id: "W-RETURN-04", text: "A filename is a decent opening." },
	{ id: "W-RETURN-07", text: "Bring a symptom, a file, or a plan." },
	{ id: "W-RETURN-09", text: "Your working theory is welcome. Evidence too." },
	{ id: "W-RETURN-10", text: "If it looks wrong, say where." },
	{ id: "W-RETURN-13", text: "Tell me the outcome you're after." },
	{ id: "W-RETURN-14", text: "Name what may change. Name what must not." },
	{ id: "W-RETURN-20", text: "Mark the part that doesn't add up." },
	{ id: "W-RETURN-28", text: "We can start by looking, not changing." },
	{ id: "W-RETURN-29", text: "Tell me which assumption needs checking." },
	{ id: "W-RETURN-32", text: "Tell me what you want left alone." },
	{ id: "W-RETURN-33", text: "Bring the version you don't quite trust." },
	{ id: "W-RETURN-36", text: "No need to make it sound simple." },
	{ id: "W-RETURN-37", text: "Tell me where you want a second opinion." },
	{ id: "W-RETURN-41", text: "Show me where it stopped making sense." },
	{ id: "W-RETURN-42", text: "If you've got a hunch, bring it." },
	{ id: "W-RETURN-44", text: "Point me at the evidence." },
	{ id: "W-RETURN-46", text: "If it's complicated, bring the inconvenient details." },
	{ id: "W-RETURN-47", text: "Not everything suspicious is broken." },
];

const FIRST: readonly WelcomeLine[] = [
	{ id: "W-FIRST-01", text: "First visit. The chain of command is short." },
	{ id: "W-FIRST-04", text: "You can begin with a review, not a rewrite." },
	{ id: "W-FIRST-06", text: "A first request can be a question." },
	{ id: "W-FIRST-07", text: "No case history required to begin." },
];

const LONG: readonly WelcomeLine[] = [
	{ id: "W-LONG-01", text: "The gap needs no report." },
];

const LATE: readonly WelcomeLine[] = [
	{ id: "W-LATE-02", text: "Past eleven. The rules are unchanged." },
];

export const WELCOME_POOLS = { RETURN, FIRST, LONG, LATE } as const;

export const ALL_WELCOME_LINES: readonly WelcomeLine[] = [
	...RETURN,
	...FIRST,
	...LONG,
	...LATE,
];

const LONG_GAP_DAYS = 7;
const LATE_HOUR = 23;

type Stored = { date: string; id: string };

/** Local calendar day as YYYY-MM-DD. */
export function localDay(now: Date): string {
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${now.getFullYear()}-${month}-${day}`;
}

function dayNumber(day: string): number {
	const [year, month, date] = day.split("-").map(Number);
	return Math.round(Date.UTC(year, month - 1, date) / 86_400_000);
}

function lineById(id: string): WelcomeLine | undefined {
	return ALL_WELCOME_LINES.find((line) => line.id === id);
}

function parseStored(raw: string | null): Stored | null {
	if (!raw) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (
			parsed &&
			typeof parsed === "object" &&
			typeof (parsed as Stored).date === "string" &&
			/^\d{4}-\d{2}-\d{2}$/.test((parsed as Stored).date) &&
			typeof (parsed as Stored).id === "string"
		) {
			return { date: (parsed as Stored).date, id: (parsed as Stored).id };
		}
	} catch {
		// Treated as no record.
	}
	return null;
}

/**
 * The pool for this opening, before the previous line is excluded. Pure, so it
 * can be tested without storage.
 */
export function poolFor(
	previous: Stored | null,
	now: Date,
): readonly WelcomeLine[] {
	if (!previous) return FIRST;
	if (now.getHours() >= LATE_HOUR) return LATE;
	if (dayNumber(localDay(now)) - dayNumber(previous.date) >= LONG_GAP_DAYS) {
		return LONG;
	}
	return RETURN;
}

/**
 * Choose a line. `random` is a number in [0, 1). The previous line is excluded
 * everywhere; an emptied special pool falls back to the normal pool, and the
 * normal pool always has more than one line.
 */
export function pickWelcomeLine(
	previous: Stored | null,
	now: Date,
	random: number,
): WelcomeLine {
	let pool = poolFor(previous, now).filter((line) => line.id !== previous?.id);
	if (pool.length === 0) {
		pool = RETURN.filter((line) => line.id !== previous?.id);
	}
	return pool[Math.min(pool.length - 1, Math.floor(random * pool.length))];
}

let memory: Stored | null = null;
let storageBroken = false;

function readStored(): Stored | null {
	if (!storageBroken) {
		try {
			const stored = parseStored(window.localStorage.getItem(WELCOME_KEY));
			if (stored) return stored;
		} catch {
			storageBroken = true;
		}
	}
	return memory;
}

function writeStored(value: Stored): void {
	memory = value;
	if (storageBroken) return;
	try {
		window.localStorage.setItem(WELCOME_KEY, JSON.stringify(value));
	} catch {
		storageBroken = true;
	}
}

/**
 * Today's welcome line: the stored one if it was chosen today, otherwise a new
 * one that is recorded as today's.
 */
export function welcomeLineForToday(
	now: Date = new Date(),
	random: () => number = Math.random,
): WelcomeLine {
	const stored = readStored();
	const today = localDay(now);
	if (stored && stored.date === today) {
		const kept = lineById(stored.id);
		if (kept) return kept;
	}
	const line = pickWelcomeLine(stored, now, random());
	writeStored({ date: today, id: line.id });
	return line;
}

/** Test helper: forget the record, in storage and in memory. */
export function resetWelcomeLineForTests(): void {
	memory = null;
	storageBroken = false;
	try {
		window.localStorage.removeItem(WELCOME_KEY);
	} catch {
		// No window or no storage: nothing to clear.
	}
}
