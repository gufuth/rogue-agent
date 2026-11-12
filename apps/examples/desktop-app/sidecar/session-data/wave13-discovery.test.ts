import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	rows: new Map<string, { status?: string; metadata?: unknown }>(),
	opened: 0,
	closed: 0,
}));
vi.mock("@cline/core", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cline/core")>()),
	SqliteSessionStore: class {
		constructor() {
			state.opened += 1;
		}
		get(id: string) {
			return state.rows.get(id);
		}
		close() {
			state.closed += 1;
		}
	},
}));
vi.mock("./messages", () => ({
	readPersistedChatMessages: () => [{ role: "user", content: "Hello there" }],
}));
import { discoverChatSessions } from "./discovery";

let root = "";
let previous: string | undefined;

function makeSession(id: string, manifest: Record<string, unknown> = {}) {
	const dir = join(root, "sessions", id);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, `${id}.json`),
		JSON.stringify({ provider: "p", model: "m", cwd: "c", ...manifest }),
	);
	return dir;
}
const empty = { liveSessions: new Map() };

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-disc13-"));
	previous = process.env.CLINE_SESSION_DATA_DIR;
	process.env.CLINE_SESSION_DATA_DIR = join(root, "sessions");
	mkdirSync(join(root, "sessions"), { recursive: true });
	state.rows.clear();
	state.opened = 0;
	state.closed = 0;
});
afterEach(() => {
	if (previous === undefined) delete process.env.CLINE_SESSION_DATA_DIR;
	else process.env.CLINE_SESSION_DATA_DIR = previous;
	rmSync(root, { recursive: true, force: true });
});

describe("wave 13, item 1: a refresh never deletes a folder that has no database row", () => {
	it("keeps the orphaned folder and its files, and does not list it", () => {
		const dir = makeSession("orphan-1");
		writeFileSync(join(dir, "orphan-1.messages.json"), "[]");
		expect(discoverChatSessions(empty)).toEqual([]);
		expect(existsSync(dir)).toBe(true);
		expect(existsSync(join(dir, "orphan-1.messages.json"))).toBe(true);
	});
});

describe("wave 13, item 14: persisted status is honoured", () => {
	it.each([
		["running", "cancelled"],
		["starting", "cancelled"],
		["pending", "cancelled"],
		["completed", "completed"],
		["failed", "failed"],
		["cancelled", "cancelled"],
	])("a stored %s session shows as %s", (stored, shown) => {
		makeSession("s1");
		state.rows.set("s1", { status: stored, metadata: {} });
		const out = discoverChatSessions(empty) as Array<{ status: string }>;
		expect(out[0]?.status).toBe(shown);
	});
	it("falls back to the manifest status when the row has none", () => {
		makeSession("s2", { status: "running" });
		state.rows.set("s2", { metadata: {} });
		const out = discoverChatSessions(empty) as Array<{ status: string }>;
		expect(out[0]?.status).toBe("cancelled");
	});
});

describe("wave 13, item 23d: discovery closes its database handle", () => {
	it("closes the store after a normal refresh", () => {
		makeSession("s3");
		state.rows.set("s3", { status: "completed", metadata: {} });
		discoverChatSessions(empty);
		expect(state.opened).toBe(1);
		expect(state.closed).toBe(1);
	});
	it("closes the store even when reading throws", () => {
		process.env.CLINE_SESSION_DATA_DIR = join(root, "sessions");
		const bad = { liveSessions: new Map([["x", null as never]]) };
		expect(() => discoverChatSessions(bad)).toThrow();
		expect(state.closed).toBe(state.opened);
	});
});
