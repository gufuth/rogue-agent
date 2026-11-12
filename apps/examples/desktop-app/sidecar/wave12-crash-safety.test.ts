// Wave 12, item 3: a crash or a full disk in the middle of a save never
// leaves a half-written file, and a damaged chat history is reported to the
// person instead of being treated as an empty chat.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		// A full disk: part of the data lands, then the write fails.
		writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
			if (disk.full) {
				actual.writeFileSync(args[0], String(args[1]).slice(0, 4));
				throw Object.assign(new Error("ENOSPC: no space left on device"), {
					code: "ENOSPC",
				});
			}
			return actual.writeFileSync(...args);
		},
	};
});

let root = "";
const saved: Record<string, string | undefined> = {};
const KEYS = ["CLINE_SESSION_DATA_DIR", "CLINE_DIR", "CLINE_KANBAN_DATA_DIR", "HOME", "USERPROFILE"];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-crash-"));
	for (const key of KEYS) saved[key] = process.env[key];
	delete process.env.CLINE_KANBAN_DATA_DIR;
	delete process.env.CLINE_SESSION_DATA_DIR;
	disk.full = false;
	process.env.CLINE_DIR = join(root, "cline");
	process.env.HOME = join(root, "home");
	process.env.USERPROFILE = join(root, "home");
	mkdirSync(join(root, "home"), { recursive: true });
});
afterEach(() => {
	disk.full = false;
	vi.resetModules();
	for (const key of KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	rmSync(root, { recursive: true, force: true });
});

describe("atomic writes", () => {
	it("a write that fails halfway leaves the old file whole and no temp file", async () => {
		const { writeFileAtomicSync } = await import("./atomic-write");
		const target = join(root, "data.json");
		writeFileSync(target, '{"old":true}');
		disk.full = true;
		expect(() => writeFileAtomicSync(target, '{"new":true}')).toThrow(/ENOSPC/);
		disk.full = false;
		expect(readFileSync(target, "utf8")).toBe('{"old":true}');
		expect(readdirSync(root).filter((n) => n.includes(".tmp"))).toEqual([]);
	});

	it("writes the whole new content when nothing goes wrong", async () => {
		const { writeFileAtomicSync } = await import("./atomic-write");
		const target = join(root, "deep", "data.json");
		writeFileAtomicSync(target, '{"new":true}');
		expect(readFileSync(target, "utf8")).toBe('{"new":true}');
	});

	it("the session manifest is written through a temp file, never in place", async () => {
		const { writeSessionManifest, readSessionManifest } = await import("./paths");
		writeSessionManifest("s1", { sessionId: "s1", a: 1 });
		disk.full = true;
		expect(() => writeSessionManifest("s1", { sessionId: "s1", a: 2 })).toThrow();
		disk.full = false;
		expect(readSessionManifest("s1")).toEqual({ sessionId: "s1", a: 1 });
	});

	it("saved chat history survives a failed save", async () => {
		const { persistSessionMessages, readPersistedChatMessages } = await import(
			"./session-data/messages"
		);
		persistSessionMessages("s2", [{ role: "user", content: "first" }]);
		disk.full = true;
		expect(() =>
			persistSessionMessages("s2", [{ role: "user", content: "second" }]),
		).toThrow();
		disk.full = false;
		expect(readPersistedChatMessages("s2")).toEqual([
			{ role: "user", content: "first" },
		]);
	});
});

describe("damaged chat history is reported", () => {
	async function damaged() {
		const { persistSessionMessages } = await import("./session-data/messages");
		const { sharedSessionMessagesPath } = await import("./paths");
		persistSessionMessages("s3", [{ role: "user", content: "keep me" }]);
		const path = sharedSessionMessagesPath("s3");
		const text = readFileSync(path, "utf8");
		writeFileSync(path, text.slice(0, Math.floor(text.length / 2)));
		return path;
	}

	it("tells a missing history from a damaged one", async () => {
		const { inspectPersistedChatMessages } = await import("./session-data/messages");
		expect(inspectPersistedChatMessages("nope")).toEqual({ status: "missing" });
		await damaged();
		const result = inspectPersistedChatMessages("s3");
		expect(result.status).toBe("corrupt");
	});

	it("resuming a damaged chat stops with a plain message and keeps a copy", async () => {
		const path = await damaged();
		const { readChatHistoryForResume, HistoryUnreadableError } = await import(
			"./session-data/messages"
		);
		let caught: unknown;
		try {
			readChatHistoryForResume("s3");
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(HistoryUnreadableError);
		expect(String((caught as Error).message)).toMatch(/damaged/i);
		// The damaged file is moved aside, not left to be overwritten by an empty chat.
		expect(existsSync(path)).toBe(false);
		const kept = readdirSync(join(path, "..")).filter((n) => n.includes(".corrupt-"));
		expect(kept.length).toBe(1);
		expect(String((caught as Error).message)).toContain(kept[0]);
	});

	it("a chat with no saved history still resumes as new", async () => {
		const { readChatHistoryForResume } = await import("./session-data/messages");
		expect(readChatHistoryForResume("fresh")).toBeUndefined();
	});

	it("a healthy history is returned as before", async () => {
		const { persistSessionMessages, readChatHistoryForResume } = await import(
			"./session-data/messages"
		);
		persistSessionMessages("s4", [{ role: "user", content: "hi" }]);
		expect(readChatHistoryForResume("s4")).toEqual([
			{ role: "user", content: "hi" },
		]);
	});
});
