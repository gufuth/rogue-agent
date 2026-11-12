// Wave 14, item 13: a write that fails halfway leaves a partial file. The
// failing destination is removed too, not only the files written before it.
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "ra-att-partial-"));
let calls = 0;

vi.mock("node:fs", async (orig) => {
	const real = await orig<typeof import("node:fs")>();
	return {
		...real,
		writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
			calls += 1;
			if (calls === 2) {
				// A full disk: part of the file lands, then the write fails.
				real.writeFileSync(args[0], String(args[1]).slice(0, 2));
				throw new Error("disk full");
			}
			return real.writeFileSync(...args);
		},
	};
});
vi.mock("./paths", () => ({ sharedSessionDataDir: () => dir }));

import { materializeUserFiles, sessionAttachmentsDir } from "./attachments";

describe("wave 14: a half-written attachment is removed", () => {
	it("the failing file does not stay on disk", () => {
		expect(() =>
			materializeUserFiles("s2", [
				{ name: "a.txt", content: "first file" },
				{ name: "b.txt", content: "second file, secret" },
			]),
		).toThrow("disk full");
		const d = sessionAttachmentsDir("s2");
		expect(existsSync(d) ? readdirSync(d) : []).toEqual([]);
	});
});
