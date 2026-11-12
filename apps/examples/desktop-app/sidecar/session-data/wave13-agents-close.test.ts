import { describe, expect, it, vi } from "vitest";

const counts = vi.hoisted(() => ({ opened: 0, closed: 0, fail: false }));
vi.mock("@cline/core", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cline/core")>()),
	SqliteSessionStore: class {
		constructor() {
			counts.opened += 1;
		}
		get() {
			if (counts.fail) throw new Error("boom");
			return undefined;
		}
		listChildren() {
			if (counts.fail) throw new Error("boom");
			return [];
		}
		close() {
			counts.closed += 1;
		}
	},
}));
import { listSessionAgents, readChildSessionMessages } from "./agents";

describe("wave 13, item 23d: agents readers close the session database", () => {
	it("readChildSessionMessages closes after a lookup, and after a throw", () => {
		counts.opened = counts.closed = 0;
		expect(readChildSessionMessages("abc")).toBeNull();
		counts.fail = true;
		expect(readChildSessionMessages("abc")).toBeNull();
		counts.fail = false;
		expect(counts.opened).toBe(2);
		expect(counts.closed).toBe(2);
	});
	it("listSessionAgents closes after a listing, and after a throw", () => {
		counts.opened = counts.closed = 0;
		expect(listSessionAgents("root")).toEqual([]);
		counts.fail = true;
		expect(() => listSessionAgents("root")).toThrow();
		counts.fail = false;
		expect(counts.opened).toBe(2);
		expect(counts.closed).toBe(2);
	});
});
