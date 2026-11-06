import { describe, expect, it } from "vitest";
import { MATRIX_LINES } from "./copy-matrix-lines";
import manifest from "./mascot-lines-manifest.json";
import source from "./mascot-lines-source.json";

type Entry = {
	id: string;
	slot: string;
	status: string;
	where: string;
	reason: string;
	needs?: string;
};

const entries = manifest as Entry[];
const STATUSES = new Set([
	"wired",
	"wired_partial",
	"held",
	"needs_surface",
	"needs_detection",
]);

describe("mascot line manifest", () => {
	const sourceIds = (source as { id: string }[]).map((line) => line.id);
	const manifestIds = entries.map((entry) => entry.id);

	it("lists every source line exactly once", () => {
		expect(new Set(sourceIds).size).toBe(sourceIds.length);
		const counts = new Map<string, number>();
		for (const id of manifestIds) counts.set(id, (counts.get(id) ?? 0) + 1);
		const duplicated = [...counts].filter(([, n]) => n > 1).map(([id]) => id);
		const missing = sourceIds.filter((id) => !counts.has(id));
		const extra = manifestIds.filter((id) => !sourceIds.includes(id));
		expect({ duplicated, missing, extra }).toEqual({
			duplicated: [],
			missing: [],
			extra: [],
		});
		expect(entries).toHaveLength(sourceIds.length);
	});

	it("gives every line a known status and the evidence for it", () => {
		for (const entry of entries) {
			expect(STATUSES.has(entry.status), entry.id).toBe(true);
			if (entry.status === "wired") {
				expect(entry.where, entry.id).not.toBe("");
			}
			if (entry.status === "held") {
				expect(entry.reason, entry.id).not.toBe("");
			}
			if (entry.status === "needs_detection" || entry.status === "needs_surface") {
				expect(Boolean(entry.needs || entry.reason), entry.id).toBe(true);
			}
		}
	});

	it("marks as wired exactly the matrix lines the app really rotates", () => {
		const wiredMatrix = entries
			.filter((entry) => entry.where.startsWith("copy-matrix"))
			.map((entry) => entry.id)
			.sort();
		// loopGuard is written in the generator, not drawn from the 214-line bank.
		const { loopGuard: _own, ...bankSlots } = MATRIX_LINES;
		const inMatrix = Object.values(bankSlots)
			.flat()
			.map((pair) => pair.id)
			.filter((id) => id !== "app-canonical")
			.sort();
		expect(wiredMatrix).toEqual(inMatrix);
	});
});
