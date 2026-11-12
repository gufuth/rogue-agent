import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const hasBun = spawnSync("bun", ["--version"], { shell: true }).status === 0;

/**
 * Wave 23, item 3 (f28): a sidecar that is busy (one long synchronous job, as
 * when it scans a 6000-file repo) never lets its timers run, so the old poll
 * never saw the app die and the process sat at 100% CPU for minutes. The watch
 * must run somewhere the busy work cannot starve.
 */
describe.skipIf(!hasBun)("wave 23, item 3: parent-watch leaves even while busy", () => {
	it("exits within a few seconds when the parent is gone and the main thread is spinning", async () => {
		// A pid that existed and is now gone.
		const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
			encoding: "utf8",
		});
		const deadPid = Number(dead.stdout);
		expect(deadPid).toBeGreaterThan(1);

		const dir = mkdtempSync(join(tmpdir(), "pw-busy-"));
		const watchPath = resolve(__dirname, "parent-watch.ts").replace(/\\/g, "/");
		const script = join(dir, "child.ts");
		writeFileSync(
			script,
			`import { startParentWatch } from "${watchPath}";
startParentWatch({ parentPid: ${deadPid}, intervalMs: 200, onParentGone: () => process.exit(0) });
const end = Date.now() + 25000;
while (Date.now() < end) {}
process.exit(7);
`,
		);

		const started = Date.now();
		const child = spawn("bun", [script], { shell: true, stdio: "ignore" });
		const code = await new Promise<number | null>((done) => {
			const killer = setTimeout(() => {
				spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { shell: true });
				done(-999);
			}, 15000);
			child.on("exit", (c) => {
				clearTimeout(killer);
				done(c);
			});
		});
		const seconds = (Date.now() - started) / 1000;
		expect(code).not.toBe(-999);
		expect(code).not.toBe(7);
		expect(seconds).toBeLessThan(12);
	}, 30000);
});
