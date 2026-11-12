// Wave 16, A2: marketplace skill arguments reach the Windows shell, so
// shell characters are refused before anything is launched. Red first.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMarketplaceEntry } from "./marketplace";

let home: string;
let previousClineDir: string | undefined;
beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "rogue-skill-args-"));
	previousClineDir = process.env.CLINE_DIR;
	process.env.CLINE_DIR = home;
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
});
afterEach(async () => {
	vi.unstubAllEnvs();
	if (previousClineDir === undefined) delete process.env.CLINE_DIR;
	else process.env.CLINE_DIR = previousClineDir;
	await rm(home, { recursive: true, force: true });
});

const entry = (args: string[]) => ({
	id: "some-skill",
	type: "skill",
	name: "Some Skill",
	install: { args },
});
const ok = { exitCode: 0, stdout: "", stderr: "" };

describe("wave 16: skill install arguments are checked for shell characters", () => {
	for (const bad of [
		"foo & calc",
		"foo | calc",
		"foo; calc",
		"foo > out",
		"foo < in",
		"foo ^ x",
		"%PATH%",
		"foo!",
		'foo"bar',
		"foo`id`",
		"$(id)",
		"foo\ncalc",
	]) {
		it(`refuses ${JSON.stringify(bad)} and launches nothing`, async () => {
			const spawnCommand = vi.fn().mockResolvedValue(ok);
			await expect(
				installMarketplaceEntry({ entry: entry([bad]) }, { spawnCommand }),
			).rejects.toThrow(/not allowed|unsafe/i);
			expect(spawnCommand).not.toHaveBeenCalled();
		});
	}

	it("still launches a normal skill source", async () => {
		const spawnCommand = vi.fn().mockResolvedValue(ok);
		await installMarketplaceEntry(
			{ entry: entry(["https://github.com/cline/skills.git"]) },
			{ spawnCommand },
		).catch(() => undefined);
		expect(spawnCommand).toHaveBeenCalledTimes(1);
	});
});
