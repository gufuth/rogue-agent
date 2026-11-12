// Wave 11, item 7: logs are bounded. A log file that reaches its size limit is
// rotated, only a set number of old files are kept, and reading the last
// routing events never loads the whole file.
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	appendBoundedLine,
	appendBoundedLineSync,
	readTailText,
} from "./bounded-log";
import {
	appendRoutingEvent,
	MAX_ROUTING_EVENTS_READ,
	readRoutingEvents,
} from "./routing-store";

let dir: string;
let previousCline: string | undefined;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "rogue-wave11-bounds-"));
	previousCline = process.env.CLINE_DIR;
	process.env.CLINE_DIR = join(dir, "cline");
});
afterEach(() => {
	if (previousCline === undefined) delete process.env.CLINE_DIR;
	else process.env.CLINE_DIR = previousCline;
	rmSync(dir, { recursive: true, force: true });
});

describe("wave 11, item 7: size limit with rotation", () => {
	it("rotates when the limit is reached and keeps only the set number of old files", async () => {
		const file = join(dir, "stream.jsonl");
		const line = `${"x".repeat(99)}\n`; // 100 bytes
		for (let i = 0; i < 100; i++) {
			await appendBoundedLine(file, line, { maxBytes: 1000, keep: 2 });
		}
		const names = readdirSync(dir).sort();
		expect(names).toEqual(["stream.jsonl", "stream.jsonl.1", "stream.jsonl.2"]);
		for (const name of names) {
			expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(1000);
		}
	});

	it("sync version rotates the same way", () => {
		const file = join(dir, "sync.jsonl");
		const line = `${"y".repeat(49)}\n`;
		for (let i = 0; i < 60; i++) {
			appendBoundedLineSync(file, line, { maxBytes: 500, keep: 1 });
		}
		expect(readdirSync(dir).sort()).toEqual(["sync.jsonl", "sync.jsonl.1"]);
		expect(existsSync(join(dir, "sync.jsonl.2"))).toBe(false);
	});

	it("never loses the newest line to rotation", async () => {
		const file = join(dir, "newest.jsonl");
		for (let i = 0; i < 30; i++) {
			await appendBoundedLine(file, `line-${i}\n`, { maxBytes: 60, keep: 1 });
		}
		expect(readFileSync(file, "utf8")).toContain("line-29");
	});
});

describe("wave 11, item 7: bounded tail reads", () => {
	it("reads only the last bytes of a large file and drops the cut first line", () => {
		const file = join(dir, "big.jsonl");
		const lines = Array.from({ length: 20_000 }, (_, i) => `{"n":${i}}`);
		writeFileSync(file, `${lines.join("\n")}\n`);
		const tail = readTailText(file, 4096);
		expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(4096);
		const got = tail.split("\n").filter(Boolean);
		expect(got.at(-1)).toBe('{"n":19999}');
		// Every returned line is whole.
		for (const l of got) expect(() => JSON.parse(l)).not.toThrow();
	});

	it("returns the whole file when it is smaller than the window", () => {
		const file = join(dir, "small.jsonl");
		writeFileSync(file, '{"a":1}\n{"a":2}\n');
		expect(readTailText(file, 4096)).toBe('{"a":1}\n{"a":2}\n');
	});

	it("routing events: the last 500 come back from a large store", () => {
		const sessionId = "sess-bounds";
		const make = (n: number) => ({
			schemaVersion: 1,
			sessionId,
			n,
			pad: "p".repeat(200),
		});
		for (let n = 0; n < 1500; n++) appendRoutingEvent(sessionId, make(n));
		const events = readRoutingEvents(sessionId) as Array<{ n: number }>;
		expect(events).toHaveLength(MAX_ROUTING_EVENTS_READ);
		expect(events.at(-1)?.n).toBe(1499);
		expect(events[0].n).toBe(1500 - MAX_ROUTING_EVENTS_READ);
	});
});
