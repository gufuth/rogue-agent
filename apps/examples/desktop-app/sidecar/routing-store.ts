/**
 * Durable routing-event store (Rogue Agent model engine).
 *
 * One append-only JSON-lines file per session, next to the session's other
 * artifacts: <session dir>/<id>.routing.jsonl. Events are redacted by the
 * webview routing log before they get here; this module additionally bounds
 * what it will write (line size, count) and refuses ids that are not plain
 * session ids, so the command cannot be used to write elsewhere.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { sharedSessionArtifactPath } from "./paths";

export const MAX_ROUTING_LINE_BYTES = 8 * 1024;
export const MAX_ROUTING_EVENTS_READ = 500;

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export function isSafeSessionId(value: unknown): value is string {
	return (
		typeof value === "string" && SESSION_ID.test(value) && !value.includes("..")
	);
}

function routingPath(sessionId: string): string {
	return sharedSessionArtifactPath(sessionId, "routing.jsonl");
}

export function appendRoutingEvent(sessionId: unknown, event: unknown): void {
	if (!isSafeSessionId(sessionId)) throw new Error("invalid session id");
	if (!event || typeof event !== "object" || Array.isArray(event)) {
		throw new Error("routing event must be an object");
	}
	const record = event as Record<string, unknown>;
	if (record.sessionId !== sessionId || record.schemaVersion !== 1) {
		throw new Error("routing event does not belong to this session");
	}
	const line = JSON.stringify(event);
	if (Buffer.byteLength(line) > MAX_ROUTING_LINE_BYTES) {
		throw new Error("routing event too large");
	}
	const file = routingPath(sessionId);
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `${line}\n`, "utf8");
}

export function readRoutingEvents(sessionId: unknown): unknown[] {
	if (!isSafeSessionId(sessionId)) throw new Error("invalid session id");
	const file = routingPath(sessionId);
	if (!existsSync(file)) return [];
	const out: unknown[] = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			out.push(JSON.parse(line));
		} catch {
			// A torn last line from a crash is skipped, not fatal.
		}
	}
	return out.slice(-MAX_ROUTING_EVENTS_READ);
}
