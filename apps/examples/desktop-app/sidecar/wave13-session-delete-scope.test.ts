import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionDeleteTargets, sharedSessionDataDir } from "./paths";

let root = "";
let previous: string | undefined;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-sessions13-"));
	previous = process.env.CLINE_SESSION_DATA_DIR;
	process.env.CLINE_SESSION_DATA_DIR = join(root, "sessions");
});
afterEach(() => {
	if (previous === undefined) delete process.env.CLINE_SESSION_DATA_DIR;
	else process.env.CLINE_SESSION_DATA_DIR = previous;
	rmSync(root, { recursive: true, force: true });
});

describe("wave 13, item 2: a delete stays inside the selected session's own folder", () => {
	it("a record pointing into session B leaves B's folder and files off the list", () => {
		const inB = join(sharedSessionDataDir(), "sess-b", "sess-b.messages.json");
		const targets = sessionDeleteTargets("sess-a", [inB]);
		expect(targets.dirs.map((d) => resolve(d))).not.toContain(
			resolve(dirname(inB)),
		);
		expect(targets.files.map((f) => resolve(f))).not.toContain(resolve(inB));
		expect(targets.dirs.map((d) => resolve(d))).toEqual([
			resolve(join(sharedSessionDataDir(), "sess-a")),
		]);
	});

	it("still lists a nested folder that belongs to the session itself", () => {
		const nested = join(sharedSessionDataDir(), "sess-a", "sub", "x.messages.json");
		const targets = sessionDeleteTargets("sess-a", [nested]);
		expect(targets.dirs.map((d) => resolve(d))).toContain(resolve(dirname(nested)));
		expect(targets.files.map((f) => resolve(f))).toContain(resolve(nested));
	});
});
