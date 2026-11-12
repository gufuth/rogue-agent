/**
 * The error a request gets when the connection to the helper drops while it
 * is waiting for an answer. The helper may well still be doing the work, so
 * the outcome of such a request is unknown, not failed (wave 14, item 8).
 */
export const TRANSPORT_CLOSED_MESSAGE = "Desktop backend transport closed";

export function isTransportClosedError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return message.includes(TRANSPORT_CLOSED_MESSAGE);
}

/** Shown while the app asks the helper what really happened. */
export const OUTCOME_UNKNOWN_MESSAGE =
	"The connection dropped. Rogue Agent can't tell yet whether the task kept going. Checking with the helper now.";
