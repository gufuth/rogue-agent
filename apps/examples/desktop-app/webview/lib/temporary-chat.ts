/**
 * Temporary chat (wave 22): a chat that neither reads nor writes memory.
 *
 * Armed from the header before the first message. It applies to exactly one
 * new session (the next one that starts), then switches itself off, so it can
 * never stay on by accident. Sessions started this way are remembered for the
 * life of the window so the header can show the label.
 */
let armed = false;
const sessions = new Set<string>();
const listeners = new Set<() => void>();

const emit = () => {
	for (const l of listeners) l();
};

export function subscribeTemporaryChat(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function isTemporaryArmed(): boolean {
	return armed;
}

export function armTemporaryChat(on: boolean): void {
	armed = on;
	emit();
}

/** Read by a session that is starting now; clears the switch. */
export function consumeTemporaryForNewSession(): boolean {
	const was = armed;
	armed = false;
	if (was) emit();
	return was;
}

export function markTemporarySession(sessionId: string): void {
	sessions.add(sessionId);
	emit();
}

export function isTemporarySession(sessionId: string | undefined): boolean {
	return sessionId !== undefined && sessions.has(sessionId);
}

/** Tests only. */
export function resetTemporaryChat(): void {
	armed = false;
	sessions.clear();
	emit();
}
