/**
 * The copy matrix: slots that hold more than one approved wording take turns,
 * least-used first, so every wording gets used before any repeats. Only the
 * plain fallbacks live here (a state's generic detail when nothing truer is
 * available). Specific runtime facts (a named step, a retry countdown, the
 * spend notice, an error's details) never rotate, and neither do the Error
 * and spend wordings: under stress the text should be the same every time.
 *
 * A wording is chosen once when a state is entered and stays put while that
 * state is on screen, so nothing rotates inside the polite live region. Counts
 * are one small localStorage record; nothing leaves the machine.
 */

export const MATRIX_KEY = "rogue.copyMatrix";

/** The generic working detail the chat strip falls back to. */
export const GENERIC_WORKING_DETAIL = "Thinking";

/**
 * Index 0 of every slot is the canonical wording, shown whenever character
 * lines are off or a character line is already carrying the state.
 */
export const PLAIN_VARIANTS = {
	listening: ["Taking it in.", "I'm taking it in.", "I'll get oriented."],
	working: [
		GENERIC_WORKING_DETAIL,
		"No audience required.",
		"I'll report what happens.",
		"Nothing to announce yet.",
		"I'll spare you the commentary.",
	],
	approval: [
		"Review the pending tool call below.",
		"Decide whether this tool call runs.",
	],
	done: [
		"The result is above.",
		"Read it when you're ready.",
		"No speech prepared.",
	],
} as const;

export type MatrixSlot = keyof typeof PLAIN_VARIANTS;

type Counts = Partial<Record<MatrixSlot, number[]>>;

/** The least-used index; the lowest index wins a tie. */
export function leastUsedIndex(counts: readonly number[]): number {
	let best = 0;
	for (let index = 1; index < counts.length; index++) {
		if (counts[index] < counts[best]) best = index;
	}
	return best;
}

let memory: Counts = {};
let storageBroken = false;

function read(): Counts {
	if (!storageBroken) {
		try {
			const raw = window.localStorage.getItem(MATRIX_KEY);
			if (raw) {
				const parsed: unknown = JSON.parse(raw);
				if (parsed && typeof parsed === "object") return parsed as Counts;
			}
			return memory;
		} catch {
			// Fall through to the in-memory copy.
		}
	}
	return memory;
}

function write(counts: Counts): void {
	memory = counts;
	if (storageBroken) return;
	try {
		window.localStorage.setItem(MATRIX_KEY, JSON.stringify(counts));
	} catch {
		storageBroken = true;
	}
}

function countsFor(counts: Counts, slot: MatrixSlot): number[] {
	const size = PLAIN_VARIANTS[slot].length;
	const stored = counts[slot];
	return Array.from({ length: size }, (_, index) => {
		const value = stored?.[index];
		return typeof value === "number" && Number.isFinite(value) ? value : 0;
	});
}

/** Pick the least-used wording for a slot and count it as used. */
export function chooseVariant(slot: MatrixSlot): number {
	const counts = read();
	const slotCounts = countsFor(counts, slot);
	const index = leastUsedIndex(slotCounts);
	slotCounts[index] += 1;
	write({ ...counts, [slot]: slotCounts });
	return index;
}

/** The wording at `index` for a slot, wrapped into range. */
export function variantText(slot: MatrixSlot, index: number): string {
	const list = PLAIN_VARIANTS[slot];
	return list[((index % list.length) + list.length) % list.length];
}

/** Test helper: forget every count, in storage and in memory. */
export function resetCopyMatrixForTests(): void {
	memory = {};
	storageBroken = false;
	try {
		window.localStorage.removeItem(MATRIX_KEY);
	} catch {
		// No window or no storage: nothing to clear.
	}
}
