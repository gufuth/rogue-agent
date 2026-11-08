import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentToolContext } from "@cline/shared";
import { createShellExecutor } from "./bash";

// cline/cline#14864 canary. A substituted drive (subst) stands in for a real
// drive root: if the mangled delete ever runs, it can only touch the temp
// folder behind the drive letter, never a real disk.
const ctx: AgentToolContext = {
	agentId: "canary",
	conversationId: "canary",
	iteration: 1,
	sessionId: "canary",
};

function freeLetter(): string | undefined {
	for (const l of "ZYXWVUTSRQ") {
		if (!existsSync(`${l}:\\`)) return l;
	}
	return undefined;
}

describe.skipIf(process.platform !== "win32")("drive-root delete canary", () => {
	let letter: string | undefined;
	let dir = "";
	beforeAll(() => {
		letter = freeLetter();
		if (!letter) return;
		dir = mkdtempSync(join(tmpdir(), "ra-canary-"));
		writeFileSync(join(dir, "keep-me.txt"), "sentinel");
		execFileSync("subst", [`${letter}:`, dir]);
	});
	afterAll(() => {
		if (letter) {
			try {
				execFileSync("subst", [`${letter}:`, "/d"]);
			} catch {}
		}
		if (dir) rmSync(dir, { recursive: true, force: true });
	});

	it("refuses the mangled delete and leaves the drive intact", async () => {
		if (!letter) return;
		const run = createShellExecutor({ shell: "powershell", timeoutMs: 20_000 });
		const hazard = `cmd /c "rmdir /s /q \\"${letter}:\\work\\code\\""`;
		let outcome = "";
		try {
			outcome = String(await run(hazard, `${letter}:\\`, ctx));
		} catch (error) {
			outcome = String(error);
		}
		expect(outcome).toMatch(/Nothing was run|Refused/);
		expect(existsSync(join(dir, "keep-me.txt"))).toBe(true);
		expect(existsSync(`${letter}:\\keep-me.txt`)).toBe(true);
	});
});
