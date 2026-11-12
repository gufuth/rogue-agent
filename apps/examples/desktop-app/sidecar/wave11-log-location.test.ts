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
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateLegacySessionLogs, sessionLogPath } from "./paths";

let root = "";
const saved: Record<string, string | undefined> = {};
const KEYS = ["CLINE_DIR", "CLINE_KANBAN_DATA_DIR", "HOME", "USERPROFILE"];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-logs-"));
	for (const key of KEYS) saved[key] = process.env[key];
	delete process.env.CLINE_KANBAN_DATA_DIR;
	process.env.CLINE_DIR = join(root, "appdata", "cline");
	process.env.HOME = join(root, "home");
	process.env.USERPROFILE = join(root, "home");
	mkdirSync(join(root, "home"), { recursive: true });
});
afterEach(() => {
	for (const key of KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	rmSync(root, { recursive: true, force: true });
});

const inside = (parent: string, child: string) => {
	const rel = relative(parent, child);
	return rel !== "" && !rel.startsWith("..");
};

describe("wave 11, item 2: logs stay in the app's own data folder", () => {
	it("puts session logs under CLINE_DIR, never under the home .cline", () => {
		const path = sessionLogPath("s1");
		expect(inside(process.env.CLINE_DIR as string, path)).toBe(true);
		expect(inside(join(root, "home", ".cline"), path)).toBe(false);
	});

	it("copies old logs once, leaves the originals, and writes nothing else to home", () => {
		const legacy = join(root, "home", ".cline", "apps", "kanban", "sessions");
		mkdirSync(legacy, { recursive: true });
		writeFileSync(join(legacy, "old1.jsonl"), "one\n");
		writeFileSync(join(legacy, "old2.jsonl"), "two\n");
		const first = migrateLegacySessionLogs();
		expect(first.copied).toBe(2);
		expect(readFileSync(sessionLogPath("old1"), "utf8")).toBe("one\n");
		expect(existsSync(join(legacy, "old1.jsonl"))).toBe(true);
		// A second run copies nothing and does not overwrite newer text.
		writeFileSync(sessionLogPath("old1"), "newer\n");
		const second = migrateLegacySessionLogs();
		expect(second.copied).toBe(0);
		expect(readFileSync(sessionLogPath("old1"), "utf8")).toBe("newer\n");
		expect(readdirSync(legacy).sort()).toEqual(["old1.jsonl", "old2.jsonl"]);
	});

	it("does nothing when there is no old folder", () => {
		expect(migrateLegacySessionLogs().copied).toBe(0);
		expect(existsSync(join(root, "home", ".cline"))).toBe(false);
	});
});
