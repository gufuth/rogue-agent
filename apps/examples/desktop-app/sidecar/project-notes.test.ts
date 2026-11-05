import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	joinNotes,
	LEARNED_MARKER,
	readProjectNotes,
	splitNotes,
	writeProjectNotes,
} from "./project-notes";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "notes-"));
	dirs.push(d);
	return d;
};

describe("project notes", () => {
	it("round-trips the owner part and the learned part", () => {
		const text = joinNotes("Use tabs.", "Tests run with bun.");
		expect(text).toContain(LEARNED_MARKER);
		expect(splitNotes(text)).toEqual({ yours: "Use tabs.", learned: "Tests run with bun." });
	});

	it("leaves a plain AGENTS.md as the owner part", () => {
		expect(splitNotes("Be brief.\n")).toEqual({ yours: "Be brief.", learned: "" });
	});

	it("drops the learned heading when everything learned is deleted", () => {
		expect(joinNotes("Use tabs.", "  ")).toBe("Use tabs.\n");
	});

	it("writes and reads AGENTS.md in the project folder", () => {
		const root = tmp();
		expect(readProjectNotes(root).exists).toBe(false);
		const saved = writeProjectNotes(root, { yours: "A", learned: "B" });
		expect(saved).toMatchObject({ yours: "A", learned: "B", exists: true });
		expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("B");
	});

	it("refuses a relative or empty folder", () => {
		expect(() => readProjectNotes("")).toThrow();
		expect(() => writeProjectNotes("rel/path", {})).toThrow();
	});
});
