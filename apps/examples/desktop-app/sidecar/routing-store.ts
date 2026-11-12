/**
 * Durable routing-event store (Rogue Agent model engine).
 *
 * One append-only JSON-lines file per session, next to the session's other
 * artifacts: <session dir>/<id>.routing.jsonl. Events are redacted by the
 * webview routing log before they get here; this module additionally bounds
 * what it will write (line size, count) and refuses ids that are not plain
 * session ids, so the command cannot be used to write elsewhere.
 */
import { existsSync } from "node:fs";
import {
	appendBoundedLineSync,
	ROUTING_LOG_LIMITS,
	readTailText,
} from "./bounded-log";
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
	// Wave 11: the file is size-limited and rotated, never grown without end.
	appendBoundedLineSync(routingPath(sessionId), `${line}\n`, ROUTING_LOG_LIMITS);
}

/** Window read from the end of a file: room for the last 500 events at full size. */
const ROUTING_TAIL_BYTES = MAX_ROUTING_EVENTS_READ * MAX_ROUTING_LINE_BYTES;

function parseLines(text: string): unknown[] {
	const out: unknown[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			out.push(JSON.parse(line));
		} catch {
			// A torn last line from a crash is skipped, not fatal.
		}
	}
	return out;
}

export function readRoutingEvents(sessionId: unknown): unknown[] {
	if (!isSafeSessionId(sessionId)) throw new Error("invalid session id");
	const file = routingPath(sessionId);
	if (!existsSync(file)) return [];
	// Only the end of the file is read (bounded), then the newest rotated file
	// if the live one holds fewer than the last 500 events.
	let events = parseLines(readTailText(file, ROUTING_TAIL_BYTES));
	for (let n = 1; events.length < MAX_ROUTING_EVENTS_READ && n <= ROUTING_LOG_LIMITS.keep; n++) {
		const older = `${file}.${n}`;
		if (!existsSync(older)) break;
		events = [...parseLines(readTailText(older, ROUTING_TAIL_BYTES)), ...events];
	}
	return events.slice(-MAX_ROUTING_EVENTS_READ);
}
