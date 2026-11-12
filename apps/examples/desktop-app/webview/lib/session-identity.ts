/** Stable UI identity; the runtime session ID remains unchanged on the wire. */
export function sessionKey(session: {
	sessionId: string;
	environmentId?: string;
}): string {
	return JSON.stringify([session.environmentId ?? "local", session.sessionId]);
}

export function eventEnvironmentId(payload: unknown): string {
	return payload &&
		typeof payload === "object" &&
		"environmentId" in payload &&
		typeof payload.environmentId === "string"
		? payload.environmentId
		: "local";
}

/**
 * Looks a session up in a map keyed by `sessionKey`. A raw runtime session id
 * never matches such a map, which used to make a returning live thread look
 * like a made-up "running" record (wave 14, item 19).
 */
export function lookupSessionByRef<T>(
	byKey: ReadonlyMap<string, T>,
	ref: { sessionId: string; environmentId?: string },
): T | undefined {
	return byKey.get(sessionKey(ref));
}
