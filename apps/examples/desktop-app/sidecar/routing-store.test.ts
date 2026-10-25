import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	appendRoutingEvent,
	isSafeSessionId,
	MAX_ROUTING_LINE_BYTES,
	readRoutingEvents,
} from "./routing-store";

const event = (sessionId: string, id: string) => ({
	schemaVersion: 1,
	id,
	type: "takeover",
	at: "2026-10-25T00:00:00.000Z",
	sessionId,
	requestId: "req_1",
	previous: null,
	next: null,
	reason: "manual",
	initiator: "user",
});

describe("routing store (MOCK-FS: real files in a temp dir, no network)", () => {
	let dir: string;
	let previous: string | undefined;
	beforeEach(() => {
		previous = process.env.CLINE_SESSION_DATA_DIR;
		dir = mkdtempSync(join(tmpdir(), "rogue-routing-"));
		process.env.CLINE_SESSION_DATA_DIR = dir;
	});
	afterEach(() => {
		if (previous === undefined) delete process.env.CLINE_SESSION_DATA_DIR;
		else process.env.CLINE_SESSION_DATA_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	});

	it("survives a restart: events written earlier are read back in order", () => {
		appendRoutingEvent("s1", event("s1", "a"));
		appendRoutingEvent("s1", event("s1", "b"));
		// A "restart" is a fresh read with no in-memory state at all.
		const ids = readRoutingEvents("s1").map((e) => (e as { id: string }).id);
		expect(ids).toEqual(["a", "b"]);
		expect(readRoutingEvents("other")).toEqual([]);
	});

	it("rejects ids that could escape the session directory", () => {
		for (const bad of ["../x", "a/b", "a\b", "", "..", ".hidden", 5]) {
			expect(isSafeSessionId(bad)).toBe(false);
			expect(() => appendRoutingEvent(bad, event("s1", "a"))).toThrow();
		}
	});

	it("refuses an event for another session or an oversized one", () => {
		expect(() => appendRoutingEvent("s1", event("s2", "a"))).toThrow();
		expect(() =>
			appendRoutingEvent("s1", {
				...event("s1", "a"),
				notice: "x".repeat(MAX_ROUTING_LINE_BYTES),
			}),
		).toThrow();
	});

	it("skips a torn last line instead of failing the read", async () => {
		appendRoutingEvent("s1", event("s1", "a"));
		const { appendFileSync } = await import("node:fs");
		const { sharedSessionArtifactPath } = await import("./paths");
		appendFileSync(sharedSessionArtifactPath("s1", "routing.jsonl"), '{"half');
		expect(readRoutingEvents("s1")).toHaveLength(1);
	});
});
