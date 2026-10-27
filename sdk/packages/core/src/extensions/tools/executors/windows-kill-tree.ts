/**
 * Fast process-tree kill on Windows.
 *
 * `taskkill /T /F` spends 0.9 to 2.5 s (8.6 s cold) on start-up before it ends
 * anything, even for a PID that does not exist (measured, Build 25,
 * verify/b25_logs/gap4_taskkill_overhead.txt). During that window a cancelled
 * command's children keep running and can finish their work. The desktop app
 * ships `rogue-killtree.exe` (tools/rogue-killtree), which snapshots the tree and
 * ends it in about 60-330 ms. Its path arrives in ROGUE_KILLTREE_EXE.
 *
 * Returns true when the helper handled the tree, false when the caller should
 * fall back to taskkill (helper missing, failed to start, or reported a failure).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

export const KILLTREE_ENV = "ROGUE_KILLTREE_EXE";

/** Exit codes from rogue-killtree: 0 all ended, 3 root already gone. */
const HANDLED_EXIT_CODES = new Set([0, 3]);

export function resolveKillTreeHelper(
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	const candidate = env[KILLTREE_ENV]?.trim();
	if (!candidate) return undefined;
	return existsSync(candidate) ? candidate : undefined;
}

export function killTreeWithHelper(
	pid: number,
	options: { helper?: string; timeoutMs?: number } = {},
): Promise<boolean> {
	const helper = options.helper ?? resolveKillTreeHelper();
	if (process.platform !== "win32" || !helper) return Promise.resolve(false);
	return new Promise<boolean>((resolve) => {
		let done = false;
		const finish = (handled: boolean) => {
			if (done) return;
			done = true;
			clearTimeout(watchdog);
			resolve(handled);
		};
		let killer: ReturnType<typeof spawn>;
		try {
			killer = spawn(helper, [String(pid)], {
				stdio: "ignore",
				shell: false,
				windowsHide: true,
			});
		} catch {
			resolve(false);
			return;
		}
		const watchdog = setTimeout(() => {
			killer.kill();
			finish(false);
		}, options.timeoutMs ?? 5_000);
		killer.once("error", () => finish(false));
		killer.once("close", (code) =>
			finish(code !== null && HANDLED_EXIT_CODES.has(code)),
		);
	});
}
