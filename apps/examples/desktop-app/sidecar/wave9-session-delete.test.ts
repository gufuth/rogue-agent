import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionDeleteTargets, sharedSessionDataDir } from "./paths";

let root = "";
let previous: string | undefined;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-sessions-"));
	previous = process.env.CLINE_SESSION_DATA_DIR;
	process.env.CLINE_SESSION_DATA_DIR = join(root, "sessions");
});
afterEach(() => {
	if (previous === undefined) delete process.env.CLINE_SESSION_DATA_DIR;
	else process.env.CLINE_SESSION_DATA_DIR = previous;
	rmSync(root, { recursive: true, force: true });
});

/** True when the path is strictly below the session data root. */
const inside = (path: string) => {
	const rel = relative(resolve(sharedSessionDataDir()), resolve(path));
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && resolve(rel) !== rel;
};

describe("wave 9, item 2: session delete never reaches outside the session folder", () => {
	it("rejects ids with separators, dot-dot, absolute paths, odd characters or no length", () => {
		const bad = [
			"..\\x",
			"../x",
			"a/b",
			"a\\b",
			"..",
			".",
			"C:\\Windows",
			"/etc",
			`x${String.fromCharCode(0)}y`,
			"a".repeat(300),
			"",
		];
		for (const id of bad) {
			expect(() => sessionDeleteTargets(id, []), `id ${JSON.stringify(id)}`).toThrow();
		}
	});

	it("accepts the ids the app really makes, including child ids with a double underscore", () => {
		for (const good of ["1731300000000_abcde", "sess-1", "root__child", "abc.def_1"]) {
			const targets = sessionDeleteTargets(good, []);
			expect(targets.dirs.every(inside)).toBe(true);
		}
	});

	it("never lists a recorded message folder that sits outside the session root", () => {
		const outside = join(root, "precious", "notes.messages.json");
		const targets = sessionDeleteTargets("sess-1", [outside]);
		expect(targets.dirs.map((d) => resolve(d))).not.toContain(resolve(dirname(outside)));
		expect(targets.files.map((f) => resolve(f))).not.toContain(resolve(outside));
		expect(targets.dirs.every(inside)).toBe(true);
		expect(targets.files.every(inside)).toBe(true);
	});

	it("never lists the session root itself as a folder to remove", () => {
		const atRoot = join(sharedSessionDataDir(), "loose.messages.json");
		const targets = sessionDeleteTargets("sess-1", [atRoot]);
		expect(targets.dirs.map((d) => resolve(d))).not.toContain(resolve(sharedSessionDataDir()));
	});

	it("keeps a recorded folder that belongs to this session", () => {
		const mine = join(sharedSessionDataDir(), "sess-1", "sess-1.messages.json");
		const targets = sessionDeleteTargets("sess-1", [mine]);
		expect(targets.files.map((f) => resolve(f))).toContain(resolve(mine));
	});
});
