import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { broadcastChunk, createSidecarContext } from "./context";
import { sessionLogPath } from "./paths";

let root = "";
let previous: string | undefined;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-streamlog-"));
	previous = process.env.CLINE_KANBAN_DATA_DIR;
	process.env.CLINE_KANBAN_DATA_DIR = root;
});
afterEach(() => {
	if (previous === undefined) delete process.env.CLINE_KANBAN_DATA_DIR;
	else process.env.CLINE_KANBAN_DATA_DIR = previous;
	rmSync(root, { recursive: true, force: true });
});

async function logText(sessionId: string): Promise<string> {
	// Writes are chained and asynchronous; wait for them to land.
	for (let i = 0; i < 50; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 20));
		if (existsSync(sessionLogPath(sessionId))) {
			await new Promise((resolve) => setTimeout(resolve, 40));
			break;
		}
	}
	const dir = join(root, "sessions");
	return readdirSync(dir)
		.filter((name) => name.startsWith(sessionId))
		.map((name) => readFileSync(join(dir, name), "utf8"))
		.join("");
}

describe("wave 13, item 8: the stream log never holds streamed content", () => {
	it("a key split across two chunks never appears on disk, in whole or in part", async () => {
		const ctx = createSidecarContext("/local/project");
		const key = "sk-or-" + "v1-0123456789abcdef0123456789abcdef0123456789abcdef";
		const first = key.slice(0, 20);
		const second = key.slice(20);
		broadcastChunk(ctx, "split-1", "text", `my key is ${first}`);
		broadcastChunk(ctx, "split-1", "text", `${second} thanks`);
		const text = await logText("split-1");
		expect(text.length).toBeGreaterThan(0);
		expect(text).not.toContain(key);
		expect(text).not.toContain(first);
		expect(text).not.toContain(second);
	});

	it("still records that a chunk happened: stream, size and time", async () => {
		const ctx = createSidecarContext("/local/project");
		broadcastChunk(ctx, "meta-1", "text", "hello");
		const text = await logText("meta-1");
		const record = JSON.parse(text.trim().split("\n")[0]);
		expect(record).toMatchObject({ stream: "text", length: 5 });
		expect(typeof record.ts).toBe("number");
		expect(record.chunk).toBeUndefined();
	});
});
