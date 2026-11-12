export type ContextWord = "Plenty" | "Getting full" | "Start fresh";

/** Share of the model's window still free, 0 to 1; null when it is not known yet. */
export function contextLeft(used: number, windowSize: number | undefined): number | null {
	if (!windowSize || windowSize <= 0 || !Number.isFinite(used) || used <= 0) return null;
	return Math.min(1, Math.max(0, 1 - used / windowSize));
}

/**
 * One plain word for how full the chat's memory is. Cut-offs are Claude's
 * choice, and Ian can change them: plenty above half left, getting full from
 * half down to a fifth, start fresh below a fifth.
 */
export function contextWord(left: number): ContextWord {
	if (left > 0.5) return "Plenty";
	if (left >= 0.2) return "Getting full";
	return "Start fresh";
}
