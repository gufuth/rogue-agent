/**
 * Wave 15, item 4: a `/compact` in progress is an active operation of its
 * session. Stop, abort, reset and shutdown cancel it, and the close guard
 * counts it as running.
 */
const active = new Map<string, AbortController>();

/** Starts tracking a compaction; a second one for the same session replaces the first. */
export function beginCompaction(sessionId: string): AbortController {
	active.get(sessionId)?.abort();
	const controller = new AbortController();
	active.set(sessionId, controller);
	return controller;
}

export function endCompaction(
	sessionId: string,
	controller: AbortController,
): void {
	if (active.get(sessionId) === controller) active.delete(sessionId);
}

export function cancelCompaction(sessionId: string): boolean {
	const controller = active.get(sessionId);
	if (!controller) return false;
	controller.abort();
	return true;
}

export function cancelAllCompactions(): void {
	for (const controller of active.values()) controller.abort();
}

export function isCompacting(sessionId?: string): boolean {
	return sessionId === undefined ? active.size > 0 : active.has(sessionId);
}
