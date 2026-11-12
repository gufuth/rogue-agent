import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "ra-att-"));
let calls = 0;

vi.mock("node:fs", async (orig) => {
	const real = await orig<typeof import("node:fs")>();
	return {
		...real,
		writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
			calls += 1;
			if (calls === 3) throw new Error("disk full");
			return real.writeFileSync(...args);
		},
	};
});
vi.mock("./paths", () => ({ sharedSessionDataDir: () => dir }));

import { materializeUserFiles, sessionAttachmentsDir } from "./attachments";

describe("wave 13: attachment staging rolls back", () => {
	beforeEach(() => {
		calls = 0;
	});
	afterEach(() => {
		vi.clearAllMocks();
	});
	it("a failing third write leaves none of the first two behind", () => {
		expect(() =>
			materializeUserFiles("s1", [
				{ name: "a.txt", content: "a" },
				{ name: "b.txt", content: "b" },
				{ name: "c.txt", content: "c" },
			]),
		).toThrow("disk full");
		const d = sessionAttachmentsDir("s1");
		expect(existsSync(d) ? readdirSync(d) : []).toEqual([]);
	});
});
