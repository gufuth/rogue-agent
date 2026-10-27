import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	KILLTREE_ENV,
	killTreeWithHelper,
	resolveKillTreeHelper,
} from "./windows-kill-tree";

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe("windows kill-tree helper", () => {
	it("is not used when the env var is unset or points nowhere", async () => {
		expect(resolveKillTreeHelper({})).toBeUndefined();
		expect(
			resolveKillTreeHelper({ [KILLTREE_ENV]: join(tmpdir(), "no-such-killtree.exe") }),
		).toBeUndefined();
		// A helper that cannot start hands the job back to taskkill.
		expect(
			await killTreeWithHelper(999_999, {
				helper: join(tmpdir(), "no-such-killtree.exe"),
			}),
		).toBe(false);
	});

	const helper = resolveKillTreeHelper();
	it.runIf(process.platform === "win32" && helper)(
		"ends a detached grandchild that taskkill would miss if the root died first",
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "killtree-test-"));
			try {
				const ready = join(dir, "ready");
				const pidFile = join(dir, "pid");
				const parent = [
					'const { spawn } = require("node:child_process")',
					'const { writeFileSync } = require("node:fs")',
					`const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", detached: true })`,
					`writeFileSync(${JSON.stringify(pidFile)}, String(c.pid))`,
					`writeFileSync(${JSON.stringify(ready)}, "ready")`,
					"setInterval(() => {}, 1000)",
				].join(";");
				const root = spawn(process.execPath, ["-e", parent], {
					stdio: "ignore",
					windowsHide: true,
				});
				await expect.poll(() => existsSync(ready)).toBe(true);
				const grandchild = Number(readFileSync(pidFile, "utf8"));
				const started = Date.now();
				expect(await killTreeWithHelper(root.pid!, { helper })).toBe(true);
				expect(Date.now() - started).toBeLessThan(900);
				await new Promise((r) => setTimeout(r, 50));
				expect(alive(root.pid!)).toBe(false);
				expect(alive(grandchild)).toBe(false);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);
});
