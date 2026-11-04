/**
 * Calm screen-reader announcements (D7). The transcript itself is not a live
 * region (it would read every streamed token). This turns a change of run
 * status into one short sentence, or null when nothing should be said.
 */
const BUSY = new Set(["starting", "running", "stopping"]);

export function runAnnouncement(
	previous: string | null,
	next: string,
): string | null {
	if (previous === next) return null;
	const wasBusy = previous !== null && BUSY.has(previous);
	const isBusy = BUSY.has(next);
	if (isBusy && !wasBusy) return "Working";
	if (!isBusy && wasBusy) {
		if (next === "error" || next === "failed") return "Stopped with an error";
		if (next === "aborted" || next === "cancelled") return "Stopped";
		return "Finished";
	}
	return null;
}
