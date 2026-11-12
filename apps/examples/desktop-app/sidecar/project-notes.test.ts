import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

describe("wave 9, item 7: saving notes never throws away text", () => {
	it("keeps the file and a backup of the person's text when the file changed underneath", () => {
		const root = tmp();
		writeProjectNotes(root, { yours: "first", learned: "" });
		// Another window or the agent changes the file after this editor loaded it.
		writeFileSync(join(root, "AGENTS.md"), "changed elsewhere\n", "utf8");

		const result = writeProjectNotes(root, {
			yours: "my long unsaved text",
			learned: "",
			expectedYours: "first",
			expectedLearned: "",
		}) as { conflict?: { backupPath: string }; yours: string };

		expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe("changed elsewhere\n");
		expect(result.conflict?.backupPath).toBeTruthy();
		expect(readFileSync(result.conflict?.backupPath ?? "", "utf8")).toContain("my long unsaved text");
		expect(result.yours).toBe("changed elsewhere");
	});

	it("saves normally when the file is what the editor loaded", () => {
		const root = tmp();
		writeProjectNotes(root, { yours: "first", learned: "" });
		const result = writeProjectNotes(root, {
			yours: "second",
			learned: "",
			expectedYours: "first",
			expectedLearned: "",
		}) as { conflict?: unknown; yours: string };
		expect(result.conflict).toBeUndefined();
		expect(readProjectNotes(root).yours).toBe("second");
	});

	it("saves over a changed file only when told to", () => {
		const root = tmp();
		writeProjectNotes(root, { yours: "first", learned: "" });
		writeFileSync(join(root, "AGENTS.md"), "changed elsewhere\n", "utf8");
		writeProjectNotes(root, {
			yours: "mine",
			learned: "",
			expectedYours: "first",
			expectedLearned: "",
			overwrite: true,
		});
		expect(readProjectNotes(root).yours).toBe("mine");
	});

	it("does not trip over a leftover temp file with the old fixed name", () => {
		const root = tmp();
		mkdirSync(join(root, "AGENTS.md.rogue-tmp"));
		expect(() => writeProjectNotes(root, { yours: "A", learned: "" })).not.toThrow();
		expect(readProjectNotes(root).yours).toBe("A");
		expect(readdirSync(root).filter((f) => f.endsWith(".rogue-tmp") && f !== "AGENTS.md.rogue-tmp")).toEqual([]);
	});
});
